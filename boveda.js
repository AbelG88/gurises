/* Bóveda local: los datos de la app se guardan cifrados (AES-GCM 256) en IndexedDB, con una llave
   aleatoria del dispositivo que el navegador no deja exportar. No se pide ninguna clave para entrar.
   - Protege de copias del almacenamiento del navegador; no de quien use el dispositivo desbloqueado.
   - Si el navegador borra los datos del sitio, la llave se va con ellos: sin respaldo, no hay recuperación.
   - Datos viejos en localStorage (sin cifrar) se pasan a la bóveda y recién se borran cuando la copia
     cifrada se pudo leer de vuelta igual.
   - Si el navegador no tiene cifrado o IndexedDB (por ejemplo, sin https), sigue en localStorage como antes.
   Uso: const B = crearBoveda('app', 'clave_localStorage');
        const texto = await B.abrir();   // null si no hay datos; lanza Error('perdida') si faltan llaves
        B.guardar(texto);                // en memoria al instante; se cifra y escribe enseguida
        await B.flush();                 // antes de recargar o cambiar de página
        B.alFallar = e => {...};         // error al escribir (por ejemplo, falta de espacio) */
function crearBoveda(app, lsKey){
  'use strict';
  const soporta = !!(window.crypto && crypto.subtle && window.indexedDB && window.TextEncoder);
  const te = soporta ? new TextEncoder() : null, td = soporta ? new TextDecoder() : null;
  const aad = soporta ? te.encode(app + ':' + lsKey) : null;
  let llave = null, pendiente = null, hayPendiente = false, cadena = Promise.resolve(), programado = false, planoViejo = false;
  const B = { modo: 'plano', alFallar: null };

  function idb(modo, fn){
    return new Promise((res, rej) => {
      const r = indexedDB.open(app + '-boveda', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onerror = () => rej(r.error);
      r.onsuccess = () => {
        const db = r.result, tx = db.transaction('kv', modo), q = fn(tx.objectStore('kv'));
        tx.oncomplete = () => { db.close(); res(q && q.result); };
        tx.onerror = tx.onabort = () => { db.close(); rej(tx.error || new Error('idb')); };
      };
    });
  }
  const leer = n => idb('readonly', s => s.get(n));
  const poner = (n, v) => idb('readwrite', s => s.put(v, n));
  const lsGet = () => { try{ return localStorage.getItem(lsKey); }catch(e){ return null; } };
  const lsSet = v => { try{ localStorage.setItem(lsKey, v); return true; }catch(e){ return e; } };
  const lsDel = () => { try{ localStorage.removeItem(lsKey); }catch(e){} };

  async function cifrar(texto){
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData:aad}, llave, te.encode(texto));
    return { v:1, iv, ct };
  }
  async function descifrar(d){
    const pt = await crypto.subtle.decrypt({name:'AES-GCM', iv:d.iv, additionalData:aad}, llave, d.ct);
    return td.decode(pt);
  }

  B.abrir = async function(){
    if(!soporta) return lsGet();
    try{ if(navigator.storage && navigator.storage.persist) navigator.storage.persist(); }catch(e){}
    let datos, k;
    try{ k = await leer('llave'); datos = await leer('datos'); }
    catch(e){ console.warn('Bóveda: sin IndexedDB, sigue sin cifrar', e); return lsGet(); }
    if(datos){
      if(!k) throw new Error('perdida');
      llave = k; B.modo = 'cifrado';
      let texto;
      try{ texto = await descifrar(datos); }catch(e){ throw new Error('perdida'); }
      if(lsGet() !== null) lsDel(); // resto de una migración ya verificada
      return texto;
    }
    if(!k){
      k = await crypto.subtle.generateKey({name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
      await poner('llave', k);
    }
    llave = k; B.modo = 'cifrado';
    const plano = lsGet();
    planoViejo = plano !== null;
    return plano;
  };

  async function escribir(){
    if(!hayPendiente) return;
    const texto = pendiente; hayPendiente = false;
    if(B.modo !== 'cifrado'){
      const r = lsSet(texto);
      if(r !== true && B.alFallar) B.alFallar(r);
      return;
    }
    try{
      const d = await cifrar(texto);
      await poner('datos', d);
      if(planoViejo){
        const vuelta = await descifrar(await leer('datos'));
        if(vuelta === texto){ lsDel(); planoViejo = false; }
      }
    }catch(e){
      console.error('Bóveda: no se pudo guardar', e);
      if(B.alFallar) B.alFallar(e);
    }
  }
  B.guardar = function(texto){
    pendiente = texto; hayPendiente = true;
    if(!programado){
      programado = true;
      Promise.resolve().then(() => { programado = false; cadena = cadena.then(escribir, escribir); });
    }
    return true;
  };
  B.flush = function(){
    return new Promise(r => setTimeout(r, 0)).then(() => cadena).then(() => hayPendiente ? (cadena = cadena.then(escribir, escribir)) : null);
  };
  /* Borra los datos cifrados y la llave (para "empezar de nuevo" cuando la llave se perdió). */
  B.borrarTodo = async function(){
    lsDel();
    if(!soporta) return;
    try{ await idb('readwrite', s => { s.delete('datos'); return s.delete('llave'); }); }catch(e){}
  };
  return B;
}
