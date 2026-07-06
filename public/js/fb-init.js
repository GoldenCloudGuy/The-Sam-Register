// Firebase initialization using compat API
const firebaseConfig = {
  apiKey: "AIzaSyCXnMyEXOCZdiq2m7aMdOtwFfhwiDt8OjE",
  authDomain: "the-sam-register.firebaseapp.com",
  databaseURL: "https://the-sam-register-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "the-sam-register",
  storageBucket: "the-sam-register.firebasestorage.app",
  messagingSenderId: "900681363935",
  appId: "1:900681363935:web:a6795d1e94d9c9e477546a",
  measurementId: "G-4V2KMJ02H1"
};

// Initialize Firebase using compat API
firebase.initializeApp(firebaseConfig);

// Initialize Analytics (optional)
if (firebase.analytics) {
  firebase.analytics();
}
