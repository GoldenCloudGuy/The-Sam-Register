/**
 * Import function triggers from their respective submodules:
 *
 * const {onCall} = require("firebase-functions/v2/https");
 * const {onDocumentWritten} = require("firebase-functions/v2/firestore");
 *
 * See a full list of supported triggers at https://firebase.google.com/docs/functions
 */

const { onObjectFinalized } = require("firebase-functions/v2/storage");
const { onRequest } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const { getStorage } = require("firebase-admin/storage");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { initializeApp } = require("firebase-admin/app");
const crypto = require("crypto");
const { Storage } = require("@google-cloud/storage");

// Initialize Firebase Admin
initializeApp();

/**
 * Helper to compute SHA-256 of a GCS object by streaming.
 */
async function computeSha256ForGcsFile(bucketName, filePath) {
  const storage = new Storage();
  const file = storage.bucket(bucketName).file(filePath);
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => {
    file
      .createReadStream()
      .on("data", (data) => hash.update(data))
      .on("error", reject)
      .on("end", resolve);
  });
  return hash.digest("hex");
}

/**
 * Optionally count files in a ZIP by scanning entries without full extract.
 */
async function countZipEntries(bucketName, filePath) {
  // For robustness and to avoid extra dependencies, we skip heavy parsing for large archives.
  // Return null to indicate unknown.
  return null;
}

/**
 * Build public https URL with alt=media for a storage path
 */
function buildPublicDownloadUrl(projectId, storagePath) {
  const encoded = encodeURIComponent(storagePath.replace(/^\//, ""));
  return `https://firebasestorage.googleapis.com/v0/b/${projectId}.appspot.com/o/${encoded}?alt=media`;
}

function parseStoragePath(objectName) {
  // Expect apps/<slug>/<version>/artifact.zip
  const parts = objectName.split("/");
  if (parts.length < 4) return null;
  if (parts[0] !== "apps") return null;
  const slug = parts[1];
  const version = parts[2];
  const filename = parts.slice(3).join("/");
  return { slug, version, filename };
}

/**
 * Storage trigger: on finalize of apps/{slug}/{version}/artifact.zip
 */
exports.onArtifactFinalize = onObjectFinalized({ 
  region: "us-central1",
  timeoutSeconds: 540,
  memory: "1GiB"
}, async (event) => {
    const { bucket: bucketName, name: objectName, metadata: objectMeta, size, timeCreated } = event.data;
    if (!objectName) return;
    if (!objectName.endsWith("artifact.zip")) return;
    const parsed = parseStoragePath(objectName);
    if (!parsed) return;
    const { slug, version } = parsed;

    const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || process.env.FIREBASE_CONFIG && JSON.parse(process.env.FIREBASE_CONFIG).projectId;
    const storageAdmin = getStorage();
    const firestore = getFirestore();

    // Check if manifest already exists to prevent duplicate processing
    const manifestPath = `apps/${slug}/${version}/manifest.json`;
    try {
      const manifestFile = storageAdmin.bucket(bucketName).file(manifestPath);
      const [exists] = await manifestFile.exists();
      if (exists) {
        logger.info("Manifest already exists, skipping duplicate processing", { slug, version });
        return;
      }
    } catch (err) {
      logger.warn("Error checking manifest existence, proceeding with processing", { slug, version, error: err.message });
    }

    const sha256 = await computeSha256ForGcsFile(bucketName, objectName);
    const sizeBytes = Number(size || 0);
    const fileCount = await countZipEntries(bucketName, objectName);
    const custom = objectMeta || {};
    const originalFilename = custom.original_filename || custom.fileName || "artifact.zip";
    const name = custom.name || slug;
    const description = custom.description || "";
    const uploaderUid = custom.uploader_uid || null;
    const providedVersion = custom.version || version;

    const storagePath = `apps/${slug}/${providedVersion}/artifact.zip`;
    const downloadUrlPublic = buildPublicDownloadUrl(projectId, storagePath);
    const manifestUrl = buildPublicDownloadUrl(projectId, manifestPath);

    const manifest = {
      name,
      slug,
      version: providedVersion,
      description,
      time_uploaded: timeCreated || new Date().toISOString(),
      uploader_uid: uploaderUid,
      size_bytes: sizeBytes,
      sha256,
      original_filename: originalFilename,
      storage_path: `gs://${bucketName}/${storagePath}`,
      download_url_public: downloadUrlPublic,
      manifest_url: manifestUrl,
      file_count: fileCount,
    };

    // Write manifest.json to storage with retry logic
    const bucket = storageAdmin.bucket(bucketName);
    let retries = 0;
    const maxRetries = 3;
    
    while (retries < maxRetries) {
      try {
        await bucket.file(manifestPath).save(JSON.stringify(manifest, null, 2), {
          contentType: "application/json",
          metadata: { cacheControl: "public, max-age=60" },
          resumable: false,
        });
        break; // Success, exit retry loop
      } catch (err) {
        retries++;
        if (err.message.includes("rate limit") && retries < maxRetries) {
          logger.warn(`Rate limit hit, retrying manifest creation (${retries}/${maxRetries})`, { slug, version });
          await new Promise(resolve => setTimeout(resolve, 1000 * retries)); // Exponential backoff
        } else {
          throw err; // Re-throw if not rate limit or max retries reached
        }
      }
    }

    // Firestore writes
    const appDocRef = firestore.collection("apps").doc(slug);
    const releaseDocRef = appDocRef.collection("releases").doc(providedVersion);
    const nowTs = new Date();
    await appDocRef.set(
      {
        name,
        slug,
        created_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
        latest: {
          version: providedVersion,
          storage_path: `gs://${bucketName}/apps/${slug}/latest/artifact.zip`,
          manifest_url: buildPublicDownloadUrl(projectId, `apps/${slug}/latest/manifest.json`),
        },
      },
      { merge: true }
    );
    await releaseDocRef.set(
      {
        ...manifest,
        time_uploaded: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    // Copy to latest
    const latestArtifactPath = `apps/${slug}/latest/artifact.zip`;
    const latestManifestPath = `apps/${slug}/latest/manifest.json`;
    await bucket.file(storagePath).copy(bucket.file(latestArtifactPath));
    await bucket.file(manifestPath).copy(bucket.file(latestManifestPath));

    logger.info("Processed artifact", { slug, version: providedVersion, sha256, sizeBytes });
  });

/**
 * HTTPS endpoint to mint a time-limited signed URL for downloading an artifact
 * GET /signedUrl?slug=...&version=...&minutes=...
 */
exports.signedUrl = onRequest({ 
  region: "us-central1",
  timeoutSeconds: 60,
  memory: "256MiB"
}, async (req, res) => {
  // Handle CORS
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  
  // Handle preflight request
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }
  try {
    const { slug, version, minutes } = req.query;
    if (!slug || !version) {
      res.status(400).json({ error: "missing slug or version" });
      return;
    }
    const bucketName = process.env.FUNCTIONS_EMULATOR ? process.env.STORAGE_EMULATOR_BUCKET || process.env.GCLOUD_PROJECT + ".appspot.com" : process.env.GCLOUD_PROJECT + ".appspot.com";
    const storage = new Storage();
    const filePath = `apps/${slug}/${version}/artifact.zip`;
    const [url] = await storage.bucket(bucketName).file(filePath).getSignedUrl({
      action: "read",
      expires: Date.now() + 1000 * 60 * (Number(minutes) || 15),
    });
    res.json({ url });
  } catch (e) {
    logger.error("signedUrl error", e);
    res.status(500).json({ error: String(e) });
  }
});

/**
 * HTTPS endpoint to delete a containerized thing from both Firestore and Storage
 * POST /deleteContainerizedThing
 * Body: { slug: "app-slug", version: "1.0.0", deleteLatest: false }
 */
exports.deleteContainerizedThing = onRequest({ 
  region: "us-central1",
  timeoutSeconds: 300,
  memory: "512MiB"
}, async (req, res) => {
  // Handle CORS
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  
  // Handle preflight request
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  try {
    // Only allow POST requests
    if (req.method !== 'POST') {
      res.status(405).json({ error: "Method not allowed. Use POST." });
      return;
    }

    // For httpsCallable, data is in req.body.data
    const { slug, version, deleteLatest = false } = req.body.data || req.body;
    
    if (!slug) {
      res.status(400).json({ error: "Missing required parameter: slug" });
      return;
    }

    if (!version && !deleteLatest) {
      res.status(400).json({ error: "Either version or deleteLatest must be provided" });
      return;
    }

    const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || process.env.FIREBASE_CONFIG && JSON.parse(process.env.FIREBASE_CONFIG).projectId;
    const storageAdmin = getStorage();
    const firestore = getFirestore();
    const bucketName = projectId + ".appspot.com";

    logger.info("Starting deletion of containerized thing", { slug, version, deleteLatest });

    try {
      if (deleteLatest) {
        // Delete latest version
        await deleteLatestVersion(storageAdmin, firestore, bucketName, slug);
        logger.info("Successfully deleted latest version", { slug });
      } else {
        // Delete specific version
        await deleteSpecificVersion(storageAdmin, firestore, bucketName, slug, version);
        logger.info("Successfully deleted specific version", { slug, version });
      }

      const response = { 
        success: true, 
        message: deleteLatest ? 
          `Successfully deleted latest version of ${slug}` : 
          `Successfully deleted version ${version} of ${slug}`,
        deleted: { slug, version, deleteLatest }
      };
      
      res.json(response);

    } catch (error) {
      logger.error("Error during deletion", { slug, version, deleteLatest, error: error.message });
      const errorResponse = { 
        error: "Failed to delete containerized thing", 
        details: error.message,
        deleted: { slug, version, deleteLatest }
      };
      res.status(500).json(errorResponse);
    }

  } catch (e) {
    logger.error("deleteContainerizedThing error", e);
    res.status(500).json({ error: String(e) });
  }
});

/**
 * HTTPS endpoint to delete an entire app with all its versions
 * POST /deleteEntireApp
 * Body: { slug: "app-slug" }
 */
exports.deleteEntireApp = onRequest({ 
  region: "us-central1",
  timeoutSeconds: 540,
  memory: "1GiB"
}, async (req, res) => {
  // Handle CORS
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  
  // Handle preflight request
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  try {
    // Only allow POST requests
    if (req.method !== 'POST') {
      res.status(405).json({ error: "Method not allowed. Use POST." });
      return;
    }

    // For httpsCallable, data is in req.body.data
    const { slug } = req.body.data || req.body;
    
    if (!slug) {
      res.status(400).json({ error: "Missing required parameter: slug" });
      return;
    }

    const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || process.env.FIREBASE_CONFIG && JSON.parse(process.env.FIREBASE_CONFIG).projectId;
    const storageAdmin = getStorage();
    const firestore = getFirestore();
    const bucketName = projectId + ".appspot.com";

    logger.info("Starting deletion of entire app", { slug });

    try {
      await deleteEntireAppData(storageAdmin, firestore, bucketName, slug);
      
      // Return success response
      res.json({
        success: true, 
        message: `Successfully deleted entire app: ${slug}`,
        deleted: { slug }
      });

    } catch (error) {
      logger.error("Error during entire app deletion", { slug, error: error.message });
      const errorResponse = { 
        error: "Failed to delete entire app", 
        details: error.message,
        deleted: { slug }
      };
      res.status(500).json(errorResponse);
    }

  } catch (e) {
    logger.error("deleteEntireApp error", e);
    res.status(500).json({ error: String(e) });
  }
});

/**
 * Helper function to delete a specific version
 */
async function deleteSpecificVersion(storageAdmin, firestore, bucketName, slug, version) {
  const bucket = storageAdmin.bucket(bucketName);
  
  // Delete from Storage
  const storagePaths = [
    `apps/${slug}/${version}/artifact.zip`,
    `apps/${slug}/${version}/manifest.json`
  ];

  // Delete storage files
  for (const path of storagePaths) {
    try {
      const file = bucket.file(path);
      const [exists] = await file.exists();
      if (exists) {
        await file.delete();
        logger.info("Deleted storage file", { path });
      }
    } catch (error) {
      logger.warn("Failed to delete storage file", { path, error: error.message });
    }
  }

  // Delete from Firestore
  const releaseDocRef = firestore.collection("apps").doc(slug).collection("releases").doc(version);
  await releaseDocRef.delete();
  logger.info("Deleted Firestore release document", { slug, version });

  // Check if this was the latest version and update if necessary
  const appDocRef = firestore.collection("apps").doc(slug);
  const appDoc = await appDocRef.get();
  
  if (appDoc.exists) {
    const appData = appDoc.data();
    if (appData.latest && appData.latest.version === version) {
      // Find the most recent version to set as new latest
      const releasesSnapshot = await appDocRef.collection("releases").orderBy("time_uploaded", "desc").limit(1).get();
      
      if (!releasesSnapshot.empty) {
        const latestRelease = releasesSnapshot.docs[0];
        const latestData = latestRelease.data();
        
                 // Update latest in app document
         await appDocRef.update({
           latest: {
             version: latestData.version,
             storage_path: `gs://${bucketName}/apps/${slug}/latest/artifact.zip`,
             manifest_url: buildPublicDownloadUrl(process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || process.env.FIREBASE_CONFIG && JSON.parse(process.env.FIREBASE_CONFIG).projectId, `apps/${slug}/latest/manifest.json`),
           },
          updated_at: FieldValue.serverTimestamp()
        });

        // Copy the most recent version to latest folder
        const latestArtifactPath = `apps/${slug}/latest/artifact.zip`;
        const latestManifestPath = `apps/${slug}/latest/manifest.json`;
        
        try {
          await bucket.file(`apps/${slug}/${latestData.version}/artifact.zip`).copy(bucket.file(latestArtifactPath));
          await bucket.file(`apps/${slug}/${latestData.version}/manifest.json`).copy(bucket.file(latestManifestPath));
          logger.info("Updated latest version", { slug, newLatest: latestData.version });
        } catch (error) {
          logger.warn("Failed to copy to latest folder", { error: error.message });
        }
      } else {
        // No more releases, remove latest info
        await appDocRef.update({
          latest: FieldValue.delete(),
          updated_at: FieldValue.serverTimestamp()
        });
        logger.info("Removed latest version info - no more releases", { slug });
      }
    }
  }

  // Update app document timestamp
  await appDocRef.update({
    updated_at: FieldValue.serverTimestamp()
  });
}

/**
 * Helper function to delete latest version
 */
async function deleteLatestVersion(storageAdmin, firestore, bucketName, slug) {
  const bucket = storageAdmin.bucket(bucketName);
  
  // Get the latest version from Firestore
  const appDocRef = firestore.collection("apps").doc(slug);
  const appDoc = await appDocRef.get();
  
  if (!appDoc.exists) {
    throw new Error(`App ${slug} not found`);
  }

  const appData = appDoc.data();
  if (!appData.latest || !appData.latest.version) {
    throw new Error(`No latest version found for ${slug}`);
  }

  const latestVersion = appData.latest.version;
  
  // Delete the latest version using the specific version function
  await deleteSpecificVersion(storageAdmin, firestore, bucketName, slug, latestVersion);
}

/**
 * Helper function to delete entire app data
 */
async function deleteEntireAppData(storageAdmin, firestore, bucketName, slug) {
  const bucket = storageAdmin.bucket(bucketName);
  
  // Get all releases for this app
  const appDocRef = firestore.collection("apps").doc(slug);
  const releasesSnapshot = await appDocRef.collection("releases").get();
  
  // Delete all release documents and storage files
  for (const releaseDoc of releasesSnapshot.docs) {
    const version = releaseDoc.id;
    const releaseData = releaseDoc.data();
    
    // Delete storage files for this version
    const storagePaths = [
      `apps/${slug}/${version}/artifact.zip`,
      `apps/${slug}/${version}/manifest.json`
    ];

    for (const path of storagePaths) {
      try {
        const file = bucket.file(path);
        const [exists] = await file.exists();
        if (exists) {
          await file.delete();
          logger.info("Deleted storage file", { path });
        }
      } catch (error) {
        logger.warn("Failed to delete storage file", { path, error: error.message });
      }
    }

    // Delete release document
    await releaseDoc.ref.delete();
    logger.info("Deleted Firestore release document", { slug, version });
  }

  // Delete latest folder if it exists
  const latestPaths = [
    `apps/${slug}/latest/artifact.zip`,
    `apps/${slug}/latest/manifest.json`
  ];

  for (const path of latestPaths) {
    try {
      const file = bucket.file(path);
      const [exists] = await file.exists();
      if (exists) {
        await file.delete();
        logger.info("Deleted latest storage file", { path });
      }
    } catch (error) {
      logger.warn("Failed to delete latest storage file", { path, error: error.message });
    }
  }

  // Delete the main app document
  await appDocRef.delete();
  logger.info("Deleted main app document", { slug });
}
