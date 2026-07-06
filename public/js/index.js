// Wait for DOM and Firebase to be ready
document.addEventListener('DOMContentLoaded', async function() {
  // Wait for Firebase to be fully initialized
  while (!window.firebase || !firebase.app) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  const { byId, slugify, timestampVersion, bytes, commandBlocks, requireAuth } = Common;
  const user = await requireAuth();

  const nameEl = byId('name');
  const slugEl = byId('slug');
  const descEl = byId('description');
  const versionEl = byId('version');
  const fileEl = byId('fileInput');
  const folderEl = byId('folderInput');
  const formEl = byId('uploadForm');
  const progressBar = byId('progressBar');
  const statusEl = byId('status');
  const pauseBtn = byId('pauseBtn');
  const resumeBtn = byId('resumeBtn');
  const logoutBtn = byId('logoutBtn');

  logoutBtn.addEventListener('click', ()=> firebase.auth().signOut());

  versionEl.value = timestampVersion();
  nameEl.addEventListener('input', ()=>{ if(!slugEl.dataset.touched){ slugEl.value = slugify(nameEl.value); } });
  slugEl.addEventListener('input', ()=> slugEl.dataset.touched = '1');

  function ensureZipFile(){
    return new Promise(async(resolve, reject)=>{
      if(fileEl.files && fileEl.files[0]){
        return resolve(fileEl.files[0]);
      }
      if(folderEl.files && folderEl.files.length){
        statusEl.textContent = 'Zipping folder…';
        const zip = new JSZip();
        const files = Array.from(folderEl.files);
        for(const f of files){
          const relPath = f.webkitRelativePath || f.name;
          const buf = await f.arrayBuffer();
          zip.file(relPath, buf);
        }
        const blob = await zip.generateAsync({type:'blob', compression:'DEFLATE'});
        const file = new File([blob], 'artifact.zip', { type: 'application/zip' });
        return resolve(file);
      }
      reject(new Error('Please choose a .zip or a folder.'));
    });
  }

  function uploadMetadata(slug, version){
    return {
      customMetadata: {
        name: nameEl.value,
        slug,
        version,
        description: descEl.value,
        uploader_uid: user.uid,
        original_filename: fileEl.files && fileEl.files[0] ? fileEl.files[0].name : 'artifact.zip'
      },
      cacheControl: 'public, max-age=60'
    };
  }

  formEl.addEventListener('submit', async (e)=>{
    e.preventDefault();
    
    // Prevent multiple submissions
    if (formEl.dataset.uploading === 'true') {
      return;
    }
    formEl.dataset.uploading = 'true';
    
    const slug = slugify(slugEl.value || nameEl.value);
    const version = (versionEl.value || timestampVersion());
    try{
      const file = await ensureZipFile();
      const storage = firebase.storage();
      const path = `apps/${slug}/${version}/artifact.zip`;
      const ref = storage.ref().child(path);
      const task = ref.put(file, uploadMetadata(slug, version));

      pauseBtn.disabled = false; resumeBtn.disabled = true;
      pauseBtn.onclick = ()=>{ task.pause(); pauseBtn.disabled=true; resumeBtn.disabled=false; };
      resumeBtn.onclick = ()=>{ task.resume(); pauseBtn.disabled=false; resumeBtn.disabled=true; };

      task.on('state_changed', (snap)=>{
        const pct = (snap.bytesTransferred / snap.totalBytes) * 100;
        progressBar.style.width = `${pct.toFixed(1)}%`;
        statusEl.textContent = `Uploading ${bytes(snap.bytesTransferred)} / ${bytes(snap.totalBytes)} (${pct.toFixed(1)}%)`;
      }, (err)=>{
        statusEl.textContent = `Upload error: ${err.message}`;
        formEl.dataset.uploading = 'false'; // Reset flag on error
      }, async ()=>{
        statusEl.textContent = 'Processing… waiting for manifest.json';
        // Poll for manifest.json URL
        const storageBucket = firebase.app().options.storageBucket;
        const manifestPath = `apps/${slug}/${version}/manifest.json`;
        const url = `https://firebasestorage.googleapis.com/v0/b/${storageBucket}/o/${encodeURIComponent(manifestPath)}?alt=media`;
        let attempts=0;
        while(attempts<30){
          attempts++;
          try{
            const r = await fetch(url, { cache: 'no-store' });
            if(r.ok){
              const m = await r.json();
              statusEl.innerHTML = `Done. <a href="${m.download_url_public}" target="_blank">Download</a> · <a href="${m.manifest_url}" target="_blank">manifest.json</a>`;
              break;
            }
          }catch{}
          await new Promise(r=>setTimeout(r, 1000));
        }
        if(attempts>=30){ statusEl.textContent = 'Manifest not found yet. It may appear shortly.'; }
        versionEl.value = timestampVersion();
        fileEl.value = ''; folderEl.value = '';
        formEl.dataset.uploading = 'false'; // Reset flag after completion
        loadApps();
      });
    }catch(err){
      statusEl.textContent = err.message;
      formEl.dataset.uploading = 'false'; // Reset flag on error
    }
  });

  async function loadApps(){
    const appsList = document.getElementById('appsList');
    const db = firebase.firestore();
    const snap = await db.collection('apps').orderBy('updated_at','desc').limit(50).get();
    appsList.innerHTML = '';
    snap.forEach(doc=>{
      const d = doc.data();
      const card = document.createElement('div');
      card.className = 'card-item';
      const latestVersion = d.latest && d.latest.version ? d.latest.version : '';
      const slug = d.slug;
      const cmds = commandBlocks(slug, latestVersion || 'latest');
      const updated = d.updated_at && d.updated_at.toDate ? d.updated_at.toDate().toISOString() : '';
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:center">
          <div>
            <div style="font-weight:700">${d.name||slug}</div>
            <div class="muted">slug: ${slug} · latest: ${latestVersion||'n/a'} · updated: ${updated||'n/a'}</div>
          </div>
          <div>
            <a class="btn secondary" href="/app.html?slug=${encodeURIComponent(slug)}">Open</a>
            <button class="btn danger small" data-action="delete-app" data-slug="${slug}">Delete</button>
          </div>
        </div>
        <div class="copy-row" style="margin-top:8px">
          <button class="btn secondary" data-cmd="curl">Copy curl</button>
          <button class="btn secondary" data-cmd="wget">Copy wget</button>
          <button class="btn secondary" data-cmd="ps">Copy PowerShell</button>
          <button class="btn secondary" data-cmd="latest">Copy latest</button>
        </div>
      `;
      appsList.appendChild(card);
      card.querySelectorAll('button[data-cmd]').forEach(btn=>{
        btn.addEventListener('click', ()=>{
          const t = btn.getAttribute('data-cmd');
          Common.copy(cmds[t]);
          btn.textContent = 'Copied'; setTimeout(()=>btn.textContent=`Copy ${t}` ,1000);
        });
      });
      
      // Setup delete button
      card.querySelector('button[data-action="delete-app"]').addEventListener('click', () => {
        if (confirm(`Are you sure you want to delete the entire app "${slug}"? This will remove all versions and cannot be undone.`)) {
          deleteApp(slug);
        }
      });
    });
  }

  async function deleteApp(slug) {
    try {
      if (!firebase.functions) {
        throw new Error('Firebase Functions not available');
      }
      
      const functions = firebase.functions();
      const deleteAppFunction = functions.httpsCallable('deleteEntireApp');
      
      await deleteAppFunction({
        slug: slug
      });
      
      // Visual feedback - remove the card with animation
      const cards = document.querySelectorAll('#appsList .card-item');
      for (const card of cards) {
        if (card.querySelector(`button[data-slug="${slug}"]`)) {
          card.style.transition = 'all 0.3s ease';
          card.style.opacity = '0';
          card.style.transform = 'scale(0.8)';
          setTimeout(() => card.remove(), 300);
          break;
        }
      }
      
      // Show success message
      showNotification(`App "${slug}" deleted successfully`, 'success');
      
      // Reload apps to ensure consistency
      setTimeout(() => loadApps(), 500);
      
    } catch (error) {
      console.error('Delete error:', error);
      showNotification(`Error deleting app: ${error.message}`, 'error');
    }
  }

  function showNotification(message, type = 'info') {
    // Create notification element
    const notification = document.createElement('div');
    notification.className = `notification ${type}`;
    notification.textContent = message;
    notification.style.cssText = `
      position: fixed;
      top: 20px;
      right: 20px;
      padding: 12px 20px;
      border-radius: 4px;
      color: white;
      font-weight: 500;
      z-index: 1000;
      animation: slideIn 0.3s ease;
    `;
    
    if (type === 'success') {
      notification.style.backgroundColor = '#4caf50';
    } else if (type === 'error') {
      notification.style.backgroundColor = '#f44336';
    } else {
      notification.style.backgroundColor = '#2196f3';
    }
    
    document.body.appendChild(notification);
    
    // Remove after 3 seconds
    setTimeout(() => {
      notification.style.animation = 'slideOut 0.3s ease';
      setTimeout(() => notification.remove(), 300);
    }, 3000);
  }

  // Check for deleted app message in URL
  const urlParams = new URLSearchParams(window.location.search);
  const deletedApp = urlParams.get('deleted');
  if (deletedApp) {
    showNotification(`App "${deletedApp}" deleted successfully`, 'success');
    // Clean up URL
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  loadApps();
});


