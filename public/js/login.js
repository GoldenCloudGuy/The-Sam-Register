// Wait for DOM to be ready
document.addEventListener('DOMContentLoaded', async function(){
  // Wait for Firebase to be fully initialized
  while (!window.firebase || !firebase.app) {
    // Wait for Firebase to be ready
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  const form = document.getElementById('loginForm');
  const emailEl = document.getElementById('email');
  const passwordEl = document.getElementById('password');
  const statusEl = document.getElementById('loginStatus');
  const usernameEl = document.getElementById('username');
  const signupBtn = document.getElementById('signupBtn');

  // Check if user is already logged in
  firebase.auth().onAuthStateChanged((user) => {
    if (user) {
      // Only redirect if we're not already on the dashboard
      if (window.location.pathname !== '/') {
        window.location.href = '/';
      }
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      statusEl.textContent = 'Signing in...';
      await firebase.auth().signInWithEmailAndPassword(emailEl.value, passwordEl.value);
      // Redirect will happen automatically via onAuthStateChanged
    } catch (err) {
      statusEl.textContent = `Error: ${err.message}`;
    }
  });

  signupBtn.addEventListener('click', async () => {
    try {
      statusEl.textContent = 'Creating account...';
      const cred = await firebase.auth().createUserWithEmailAndPassword(emailEl.value, passwordEl.value);
      if (usernameEl.value) {
        await cred.user.updateProfile({ displayName: usernameEl.value });
      }
      statusEl.textContent = 'Account created! You are now signed in.';
      // Redirect will happen automatically via onAuthStateChanged
    } catch (err) {
      statusEl.textContent = `Error: ${err.message}`;
    }
  });
});


