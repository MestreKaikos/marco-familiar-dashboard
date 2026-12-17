/**
 * Marc Familiar · Edició de fotografies compartides
 * Al projecte existent, reanomena doPost(e) a doPostAnterior_(e) a Code.gs
 * i afegeix aquest fitxer. Conserva Fotos.gs i la resta de fitxers.
 * Publica una versió nova de la implementació actual per conservar l'URL.
 */
function doPost(e) {
  const raw = e && e.postData && e.postData.contents;
  if (!raw || raw.length > 1600000) return doPostAnterior_(e);
  let request;
  try { request = JSON.parse(raw); } catch (_) { return doPostAnterior_(e); }
  const action = request && request.action;
  if (!['photo_list','photo_get','photo_source','photo_edit','photo_restore','photo_trash'].includes(action)) {
    return doPostAnterior_(e);
  }
  let result;
  try {
    if (!authenticated_(request.key)) throw new Error('Clau de sincronització incorrecta');
    if (action !== 'photo_edit' && raw.length > 60000) throw new Error('Petició massa gran');
    result = marcPhotoRequest_(action, request.payload || {});
  } catch (error) {
    result = {ok:false, error:String(error.message || 'No s’ha pogut actualitzar la foto').slice(0,160)};
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

// L'identificador públic és sempre el de la foto de la carpeta familiar.
// Els ID de la còpia i de la versió editada són privats i no s'accepten del client.
function marcPhotoInfo_(photo, properties) {
  const stored = properties['mf_image_' + photo.id];
  const saved = stored ? JSON.parse(stored) : null;
  const state = saved && saved.source === photo.createdAt ? saved : null;
  const edited = !!(state && state.render);
  return {
    state,
    entry: Object.assign({},photo,{
      editable:true, edited,
      revision:state ? state.revision : photo.createdAt,
      updatedAt:state ? state.revision : photo.createdAt,
      mimeType:edited ? 'image/jpeg' : photo.mimeType,
      size:edited ? state.bytes : photo.size
    })
  };
}

function marcPhotoRequest_(action, payload) {
  const props = PropertiesService.getScriptProperties();
  if (action === 'photo_list') {
    const properties = props.getProperties();
    return {ok:true,photos:familyDrivePhotos_().map(p=>marcPhotoInfo_(p,properties).entry)};
  }
  const id = validateId_(payload.id);
  const write = ['photo_edit','photo_restore','photo_trash'].includes(action);
  const lock = write ? LockService.getScriptLock() : null;
  if (lock) lock.waitLock(20000);
  try {
    const photo = familyDrivePhotos_().find(p=>p.id === id);
    if (!photo) throw new Error('La foto ja no és a la carpeta familiar. Actualitza la galeria.');
    const {state,entry} = marcPhotoInfo_(photo,props.getProperties());
    if (action === 'photo_get') {
      if (!entry.edited) return {ok:true,photo:photoGet_(payload)};
      const rendition = DriveApp.getFileById(state.render);
      if (rendition.isTrashed()) throw new Error('No es troba la versió editada. Restaura l’original.');
      return {ok:true,photo:{id,name:photo.name,mimeType:'image/jpeg',
        base64:Utilities.base64Encode(rendition.getBlob().getBytes())}};
    }
    if (typeof payload.revision !== 'string' || payload.revision !== entry.revision) {
      throw new Error('Aquesta foto ha canviat. Actualitza la galeria abans de continuar.');
    }
    const original = DriveApp.getFileById(id);
    if (original.isTrashed() || original.getLastUpdated().toISOString() !== photo.createdAt)
      throw new Error('Actualitza la galeria. La foto ha canviat.');
    if (action === 'photo_source') {
      // La vista de lectura del marc pot ser una miniatura. Preferim editar el fitxer real.
      const small = photo.size > 2900000;
      const blob = small ? original.getThumbnail() : original.getBlob();
      if (!blob || !unifiedPhotoFormat_(blob.getContentType())) throw new Error('No hi ha una vista prèvia compatible.');
      const bytes = blob.getBytes();
      if (bytes.length > 2900000) throw new Error('La foto és massa gran per editar-la al mòbil.');
      return {ok:true,photo:{id,name:photo.name,mimeType:blob.getContentType(),
        reduced:small,base64:Utilities.base64Encode(bytes)},edit:entry.edited ? state.edit : null};
    }
    if (action === 'photo_trash') {
      if (payload.confirmTrash !== true) throw new Error('Cal confirmar el trasllat a la paperera.');
      original.setTrashed(true);
      return {ok:true,removed:id};
    }
    if (!write) throw new Error('Acció no permesa');
    const revision = Utilities.getUuid();
    let next;
    if (action === 'photo_restore') {
      if (!entry.edited) throw new Error('La foto ja és l’original.');
      next = {source:photo.createdAt,revision,backup:state.backup};
    } else {
      const edit = marcValidateEdit_(payload.edit);
      const encoded = payload.base64;
      if (typeof encoded !== 'string' || encoded.length > 1400000 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('Imatge no vàlida');
      const bytes = Utilities.base64Decode(encoded);
      if (bytes.length < 6 || (bytes[0]&255)!==255 || (bytes[1]&255)!==216 || (bytes[2]&255)!==255 ||
          (bytes[bytes.length-2]&255)!==255 || (bytes[bytes.length-1]&255)!==217) throw new Error('JPEG no vàlid');
      const archive = marcPhotoArchive_(props);
      const backup = state && state.backup || original.makeCopy(id+' - '+photo.name,archive).getId();
      const file = archive.createFile(Utilities.newBlob(bytes,'image/jpeg','Edicio_'+id+'_'+revision+'.jpg'));
      next = {source:photo.createdAt,revision,backup,render:file.getId(),bytes:bytes.length,edit};
    }
    // Només canviem la referència després d'haver desat la nova versió correctament.
    props.setProperty('mf_image_'+id,JSON.stringify(next));
    return {ok:true,entry:marcPhotoInfo_(photo,{['mf_image_'+id]:JSON.stringify(next)}).entry};
  } finally {
    if (lock && lock.hasLock()) lock.releaseLock();
  }
}

function marcPhotoArchive_(props) {
  const stored = props.getProperty('MF_PHOTO_ARCHIVE');
  if (stored) {
    const folder = DriveApp.getFolderById(stored);
    if (folder.isTrashed()) throw new Error('Restaura la carpeta de còpies de Drive abans de continuar.');
    return folder;
  }
  const folder = DriveApp.createFolder('Marc Familiar · Originals i edicions');
  props.setProperty('MF_PHOTO_ARCHIVE',folder.getId());
  return folder;
}

function marcValidateEdit_(edit) {
  if (!edit || !['original','crop','blur'].includes(edit.mode) ||
      !Number.isInteger(edit.turns) || edit.turns<0 || edit.turns>3 ||
      !Number.isFinite(edit.zoom) || edit.zoom<1 || edit.zoom>4 ||
      !Number.isFinite(edit.x) || !Number.isFinite(edit.y)) throw new Error('Enquadrament no vàlid');
  return {mode:edit.mode,turns:edit.turns,zoom:edit.zoom,x:edit.x,y:edit.y};
}
