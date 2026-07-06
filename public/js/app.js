(async function(){
  const { byId, bytes, commandBlocks, requireAuth } = Common;
  await requireAuth();

  const params = new URLSearchParams(location.search);
  const slug = params.get('slug');
  if(!slug){ location.href = '/'; return; }

  const db = firebase.firestore();
  const functions = firebase.functions();
  const appDoc = await db.collection('apps').doc(slug).get();
  const appData = appDoc.data()||{ slug };
  byId('appTitle').textContent = appData.name || slug;
  byId('appMeta').textContent = `slug: ${slug}`;
  const latest = appData.latest && appData.latest.version ? appData.latest.version : null;
  if(latest){
    const cmds = Common.commandBlocks(slug, latest);
    const c = byId('latestCmds');
    c.innerHTML = '';
    ['curl','wget','ps','latest'].forEach(k=>{
      const b=document.createElement('button'); b.className='btn secondary'; b.textContent=`Copy ${k}`; b.addEventListener('click',()=>{ Common.copy(cmds[k]); b.textContent='Copied'; setTimeout(()=>b.textContent=`Copy ${k}`,900); }); c.appendChild(b);
    });
  }

  // Setup delete app button
  const deleteAppBtn = byId('deleteAppBtn');
  deleteAppBtn.addEventListener('click', () => showDeleteModal('app', null, 'Delete Entire App', `Are you sure you want to delete the entire app "${slug}"? This will remove all versions and cannot be undone.`));

  // Setup logout button
  const logoutBtn = byId('logoutBtn');
  logoutBtn.addEventListener('click', () => firebase.auth().signOut());

  // Setup modal event listeners
  const deleteModal = byId('deleteModal');
  const confirmDeleteBtn = byId('confirmDeleteBtn');
  const cancelDeleteBtn = byId('cancelDeleteBtn');
  
  cancelDeleteBtn.addEventListener('click', () => hideDeleteModal());
  
  // Close modal when clicking outside
  deleteModal.addEventListener('click', (e) => {
    if (e.target === deleteModal) hideDeleteModal();
  });

  async function loadReleases() {
    const tbody = document.querySelector('#releasesTable tbody');
    const snap = await db.collection('apps').doc(slug).collection('releases').orderBy('time_uploaded','desc').limit(200).get();
    tbody.innerHTML = '';
    snap.forEach(doc=>{
      const r = doc.data();
      const tr = document.createElement('tr');
      const dt = r.time_uploaded && r.time_uploaded.toDate ? r.time_uploaded.toDate() : (r.time_uploaded ? new Date(r.time_uploaded) : null);
      const when = dt ? dt.toISOString() : '';
      const cmds = commandBlocks(slug, r.version);
      tr.innerHTML = `
        <td>${r.version}</td>
        <td>${when}</td>
        <td>${bytes(r.size_bytes)}</td>
        <td style="font-family:monospace">${r.sha256}</td>
        <td>
          <div class="copy-row">
            <button class="btn secondary" data-cmd="curl">curl</button>
            <button class="btn secondary" data-cmd="wget">wget</button>
            <button class="btn secondary" data-cmd="ps">PowerShell</button>
            <button class="btn secondary" data-cmd="shasum">Checksum</button>
            <button class="btn secondary" data-cmd="gsutil">gsutil</button>
          </div>
        </td>
        <td>
          <button class="btn danger small" data-action="delete-release" data-version="${r.version}">Delete</button>
        </td>`;
      tbody.appendChild(tr);
      
      // Setup command buttons
      tr.querySelectorAll('button[data-cmd]').forEach(btn=>{
        btn.addEventListener('click', ()=>{
          const t = btn.getAttribute('data-cmd');
          Common.copy(cmds[t]);
          btn.textContent='Copied'; setTimeout(()=>btn.textContent=t, 900);
        });
      });
      
      // Setup delete button
      tr.querySelector('button[data-action="delete-release"]').addEventListener('click', () => {
        showDeleteModal('release', r.version, 'Delete Release', `Are you sure you want to delete version ${r.version} of "${slug}"? This cannot be undone.`);
      });
    });
  }

  function showDeleteModal(type, version, title, message) {
    byId('deleteModalTitle').textContent = title;
    byId('deleteModalMessage').textContent = message;
    deleteModal.style.display = 'flex';
    
    // Store the deletion context
    deleteModal.dataset.deleteType = type;
    deleteModal.dataset.deleteVersion = version;
    
    // Setup confirm button
    confirmDeleteBtn.onclick = () => handleDelete(type, version);
  }

  function hideDeleteModal() {
    deleteModal.style.display = 'none';
    deleteModal.dataset.deleteType = '';
    deleteModal.dataset.deleteVersion = '';
  }

  async function handleDelete(type, version) {
    try {
      hideDeleteModal();
      
      if (type === 'app') {
        await deleteEntireApp();
      } else if (type === 'release') {
        await deleteRelease(version);
      }
    } catch (error) {
      console.error('Delete error:', error);
      alert(`Error deleting ${type}: ${error.message}`);
    }
  }

  async function deleteRelease(version) {
    try {
      if (!functions) {
        throw new Error('Firebase Functions not available');
      }
      
      const deleteReleaseFunction = functions.httpsCallable('deleteContainerizedThing');
      
      await deleteReleaseFunction({
        slug: slug,
        version: version
      });
      
      // Visual feedback - remove the row with animation
      const rows = document.querySelectorAll('#releasesTable tbody tr');
      for (const row of rows) {
        if (row.querySelector(`button[data-version="${version}"]`)) {
          row.style.transition = 'all 0.3s ease';
          row.style.opacity = '0';
          row.style.transform = 'translateX(-100%)';
          setTimeout(() => row.remove(), 300);
          break;
        }
      }
      
      // Reload releases to update the table
      await loadReleases();
      
      // Update latest version display if this was the latest
      if (latest === version) {
        const appDoc = await db.collection('apps').doc(slug).get();
        const appData = appDoc.data();
        const newLatest = appData.latest && appData.latest.version ? appData.latest.version : null;
        
        if (newLatest && newLatest !== latest) {
          // Update latest version display
          const cmds = Common.commandBlocks(slug, newLatest);
          const c = byId('latestCmds');
          c.innerHTML = '';
          ['curl','wget','ps','latest'].forEach(k=>{
            const b=document.createElement('button'); b.className='btn secondary'; b.textContent=`Copy ${k}`; b.addEventListener('click',()=>{ Common.copy(cmds[k]); b.textContent='Copied'; setTimeout(()=>b.textContent=`Copy ${k}`,900); }); c.appendChild(b);
          });
        } else if (!newLatest) {
          // No more releases, clear latest display
          byId('latestCmds').innerHTML = '<div class="muted">No releases available</div>';
        }
      }
      
      // Show success message
      showNotification(`Version ${version} deleted successfully`, 'success');
    } catch (error) {
      console.error('Delete release error:', error);
      showNotification(`Error deleting version: ${error.message}`, 'error');
    }
  }

  async function deleteEntireApp() {
    try {
      if (!functions) {
        throw new Error('Firebase Functions not available');
      }
      
      const deleteAppFunction = functions.httpsCallable('deleteEntireApp');
      
      await deleteAppFunction({
        slug: slug
      });
      
      // Redirect to dashboard with success message
      showNotification(`App "${slug}" deleted successfully`, 'success');
      setTimeout(() => {
        window.location.href = '/?deleted=' + encodeURIComponent(slug);
      }, 1000);
    } catch (error) {
      console.error('Delete app error:', error);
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

  // Initial load
  await loadReleases();
})();


