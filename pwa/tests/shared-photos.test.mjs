import {test} from 'node:test';
import assert from 'node:assert/strict';

test('La passarel·la exigeix revisió, clau i confirmació per a la paperera',async()=>{
  process.env.MARC_APPS_SCRIPT_URL='https://script.google.com/macros/s/testdeployment/exec';
  const {default:relay}=await import('../api/relay.js?gallery-test');
  const key='a'.repeat(64),api='apiAction',previous=globalThis.fetch;
  const calls=[];
  globalThis.fetch=async(url,options)=>{
    calls.push(JSON.parse(options.body));
    return {ok:true,text:async()=>JSON.stringify({ok:true})};
  };
  async function send(action,payload,secret=key){
    const res={setHeader(){},status(code){this.code=code;return this;},json(){}};
    await relay({method:'POST',headers:{},body:{method:api,args:[secret,action,payload]}},res);
    return res.code;
  }
  try{
    const target={id:'foto1',revision:'v1'};
    assert.equal(await send('photo_edit',target),400);
    assert.equal(await send('photo_trash',target),400);
    assert.equal(await send('photo_delete',target),400);
    assert.equal(await send('photo_restore',{id:'foto1'}),400);
    assert.equal(await send('photo_source',target,'invalid'),401);
    assert.equal(await send('photo_compose',{}),400);
    assert.equal(await send('photo_thumbs',{ids:['a','a']}),400);
    assert.equal(await send('photo_labels',{ids:[]}),400);
    assert.equal(calls.length,0);
    for(const [action,payload] of [
      ['photo_list',{gallery:true}],
      ['photo_thumbs',{ids:['a','b']}],
      ['photo_labels',{ids:['a','b'],album:'Estiu'}],
      ['photo_compose',{operation:'op1',layout:{parts:[{id:'a'},{id:'b'}]},base64:'AQID'}]
    ]){
      assert.equal(await send(action,payload),200);
      assert.deepEqual(calls.at(-1),{key,action,payload});
    }
    for(const action of ['photo_source','photo_restore','photo_edit','photo_trash']){
      const payload={...target,confirmTrash:true,edit:{mode:'blur'},base64:'AQID'};
      assert.equal(await send(action,payload),200);
      assert.deepEqual(calls.at(-1),{key,action,payload});
    }
  }finally{globalThis.fetch=previous;}
});
