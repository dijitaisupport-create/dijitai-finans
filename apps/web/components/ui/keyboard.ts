/**
 * Paket 09 — ekran klavyesi açıkken sabit (yapışkan) işlem çubuğu içeriğin veya klavyenin üstüne binmesin:
 * görünür alan belirgin biçimde küçülünce <html data-kb="open"> yazılır; CSS sabit çubuğu normal akışa döndürür.
 * Sayfa yüklenmeden çalışan küçük betik (tema betiği gibi); veri okumaz, ağ isteği yapmaz.
 */
export const KEYBOARD_BOOT = `(function(){try{var v=window.visualViewport;if(!v)return;var base=window.innerHeight;var f=function(){var open=(base-v.height)>150;document.documentElement.dataset.kb=open?'open':'closed';};window.addEventListener('orientationchange',function(){setTimeout(function(){base=window.innerHeight;f();},300);});v.addEventListener('resize',f);}catch(e){}})();`;
