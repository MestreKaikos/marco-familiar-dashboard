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
  if (!['photo_labels','photo_thumbs','photo_compose','photo_list','photo_get','photo_source','photo_edit','photo_restore','photo_trash'].includes(action)) {
    return doPostAnterior_(e);
  }
  let result;
  try {
    if (!authenticated_(request.key)) throw new Error('Clau de sincronització incorrecta');
    if (action !== 'photo_edit' && action !== 'photo_compose' && raw.length > 60000) throw new Error('Petició massa gran');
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
  const write = ['photo_labels','photo_compose','photo_edit','photo_restore','photo_trash'].includes(action);
  const lock = write ? LockService.getScriptLock() : null;
  if (lock) lock.waitLock(20000);
  try {
    const all = familyDrivePhotos_();
    const values = props.getProperties();
    const info = new Map(all.map(p=>[p.id,marcPhotoInfo_(p,values)]));
    if (action === 'photo_list') {
      const mobile = payload.gallery === true;
      const hidden = new Set();
      info.forEach(({state})=>{
        if (state && state.layout && state.layout.hide)
          state.layout.parts.forEach(part=>hidden.add(part.id));
      });
      const photos = [];
      info.forEach(({entry,state})=>{
        if (mobile) {
          const label = JSON.parse(values['mf_tags_'+entry.id] || '{}');
          photos.push(Object.assign({},entry,label,{hidden:hidden.has(entry.id),layout:state && state.layout || null}));
        } else if (!hidden.has(entry.id)) photos.push(entry);
      });
      return {ok:true,photos,galleryVersion:2};
    }
    if (action === 'photo_thumbs') return marcThumbnails_(payload,info);
    if (action === 'photo_labels') return marcLabels_(payload,info,values,props);
    if (action === 'photo_compose') return marcCompose_(payload,info,props);
    const id = validateId_(payload.id);
    const photo = all.find(p=>p.id === id);
    if (!photo) throw new Error('La foto ja no és a la carpeta familiar. Actualitza la galeria.');
    const {state,entry} = info.get(id);
    if (state && state.layout && !['photo_get','photo_trash'].includes(action))
      throw new Error('Obre la composició per editar-la.');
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
      if (Array.from(info.values()).some(p=>p.state && p.state.layout &&
          p.state.layout.parts.some(part=>part.id===id)))
        throw new Error('Aquesta foto forma part d’una composició. Treu primer la composició.');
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
      const bytes = marcJpeg_(payload);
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

function marcJpeg_(payload) {
      const encoded = payload.base64;
      if (typeof encoded !== 'string' || encoded.length > 1400000 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('Imatge no vàlida');
      const bytes = Utilities.base64Decode(encoded);
      if (bytes.length < 6 || (bytes[0]&255)!==255 || (bytes[1]&255)!==216 || (bytes[2]&255)!==255 ||
          (bytes[bytes.length-2]&255)!==255 || (bytes[bytes.length-1]&255)!==217) throw new Error('JPEG no vàlid');
      return bytes;
}

function marcSelection_(ids,info,max) {
  if (!Array.isArray(ids) || !ids.length || ids.length>max || new Set(ids).size!==ids.length ||
      ids.some(id=>!info.has(validateId_(id)))) throw new Error('Selecció no vàlida. Actualitza la galeria.');
  return ids;
}

function marcThumbnails_(payload,info) {
  const ids = marcSelection_(payload.ids,info,6);
  const thumbs = [];
  let budget = 2850000;
  ids.forEach(id=>{
    try {
      const {state,entry} = info.get(id);
      const file = DriveApp.getFileById(entry.edited ? state.render : id);
      if (file.isTrashed()) return;
      const blob = file.getThumbnail() || (entry.size<=budget ? file.getBlob() : null);
      if (!blob || !unifiedPhotoFormat_(blob.getContentType())) return;
      const bytes = blob.getBytes();
      if (bytes.length>budget) return;
      budget-=bytes.length;
      thumbs.push({id,revision:entry.revision,mimeType:blob.getContentType(),base64:Utilities.base64Encode(bytes)});
    } catch (_) { /* La resta de miniatures es poden mostrar igualment. */ }
  });
  return {ok:true,thumbs};
}

function marcLabels_(payload,info,values,props) {
  const ids = marcSelection_(payload.ids,info,20);
  const album = typeof payload.album==='string' ? payload.album.trim() : '';
  if (typeof payload.favorite!=='boolean' && (!album || album.length>40))
    throw new Error('Escriu el nom de l’àlbum.');
  const updates = {}, tags = [];
  ids.forEach(id=>{
    const key = 'mf_tags_'+id;
    const label = JSON.parse(values[key] || '{"albums":[],"favorite":false}');
    if (typeof payload.favorite==='boolean') label.favorite=payload.favorite;
    else if (payload.remove===true) label.albums=label.albums.filter(a=>a!==album);
    else if (!label.albums.includes(album)) label.albums.push(album);
    if (label.albums.length>10) throw new Error('Pots afegir cada foto a 10 àlbums.');
    updates[key]=JSON.stringify(label);
    tags.push(Object.assign({id},label));
  });
  props.setProperties(updates,false);
  return {ok:true,tags};
}

function marcCompose_(payload,info,props) {
  const input = payload.layout || {};
  const counts = {duo:[2],trio:[3],hero:[3],grid:[4],wide:[2],free:[2,3,4]};
  if (!Object.prototype.hasOwnProperty.call(counts,input.type) || !Array.isArray(input.parts) ||
      !counts[input.type].includes(input.parts.length) || !/^#[0-9a-f]{6}$/i.test(String(input.color)))
    throw new Error('Distribució no vàlida.');
  marcSelection_(input.parts.map(p=>p.id),info,4);
  function number(n,min,max) {
    if (!Number.isFinite(n) || n<min || n>max) throw new Error('Revisa la posició de les fotos.');
    return Math.round(n*100000)/100000;
  }
  const parts = input.parts.map(p=>{
    const source=info.get(p.id);
    if ((source.state && source.state.layout) || source.entry.revision!==p.revision)
      throw new Error('Una foto ha canviat. Actualitza la galeria i torna-ho a provar.');
    return {id:p.id,revision:p.revision,zoom:number(p.zoom,1,4),x:number(p.x,-1,1),y:number(p.y,-1,1),
      left:number(p.left,0,1),top:number(p.top,0,1),w:number(p.w,.1,1),h:number(p.h,.1,1)};
  });
  const layout = {parts,type:input.type,color:String(input.color),gap:number(input.gap,0,50),
    radius:number(input.radius,0,100),text:String(input.text||'').slice(0,64),hide:input.hide===true};
  const bytes = marcJpeg_(payload);
  const operation = validateId_(payload.operation);
  const prior = Array.from(info.values()).find(row=>row.state && row.state.operation===operation);
  if (prior) return {ok:true,id:prior.entry.id};
  const revision = Utilities.getUuid();
  let file,photo;
  const next = {layout,revision,operation,bytes:bytes.length};
  if (payload.id) {
    const row = info.get(validateId_(payload.id));
    if (!row || !row.state || !row.state.layout || row.entry.revision!==payload.revision)
      throw new Error('La composició ha canviat. Actualitza la galeria.');
    photo=row.entry;
    file=marcPhotoArchive_(props).createFile(Utilities.newBlob(bytes,'image/jpeg','Composicio_'+revision+'.jpg'));
    next.render=file.getId();
  } else {
    if (info.size>=300) throw new Error('La carpeta ja té 300 fotos.');
    file=photoFolder_().createFile(Utilities.newBlob(bytes,'image/jpeg','Composicio_'+revision+'.jpg'));
    photo={id:file.getId(),createdAt:file.getLastUpdated().toISOString()};
  }
  next.source=photo.createdAt;
  try {
    props.setProperty('mf_image_'+photo.id,JSON.stringify(next));
  } catch (error) {
    file.setTrashed(true);
    throw error;
  }
  return {ok:true,id:photo.id};
}
