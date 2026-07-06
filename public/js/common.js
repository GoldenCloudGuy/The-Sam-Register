// Helpers shared across pages
(function(){
  function byId(id){ return document.getElementById(id); }
  function slugify(value){
    return (value||"").toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/(^-|-$)/g,'');
  }
  function timestampVersion(){
    const d=new Date();
    const pad=(n)=>String(n).padStart(2,'0');
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth()+1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  }
  function bytes(n){
    if(n==null) return '';
    const u=['B','KB','MB','GB','TB'];
    let i=0; let v=Number(n);
    while(v>=1024 && i<u.length-1){ v/=1024; i++; }
    return `${v.toFixed(v<10?2:1)} ${u[i]}`;
  }
  function storageBucket(){
    const cfg = firebase.app().options;
    return cfg && cfg.storageBucket;
  }
  function storageUrl(path){
    const bucket = storageBucket();
    const enc = encodeURIComponent(path);
    return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${enc}?alt=media`;
  }
  function commandBlocks(slug, version){
    const bucket = storageBucket();
    const path = `apps/${slug}/${version}/artifact.zip`;
    const latest = `apps/${slug}/latest/artifact.zip`;
    return {
      curl: `curl -L -o ${slug}.zip \\\n  https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media`,
      wget: `wget -O ${slug}.zip \\\n  "https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media"`,
      ps: `Invoke-WebRequest \`\n  -Uri "https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media" \`\n  -OutFile "${slug}.zip"`,
      latest: `curl -L -o ${slug}-latest.zip \\\n  https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(latest)}?alt=media`,
      shasum: `shasum -a 256 ${slug}.zip` ,
      gsutil: `gsutil cp gs://${bucket}/${path} ./${slug}.zip`
    };
  }
  async function requireAuth(){
    return new Promise((resolve)=>{
      firebase.auth().onAuthStateChanged((u)=>{
        if(!u){ window.location.href='/login.html'; } else { resolve(u); }
      });
    });
  }
  function copy(text){ navigator.clipboard.writeText(text); }
  window.Common={byId,slugify,timestampVersion,bytes,storageUrl,commandBlocks,requireAuth,copy};
})();


