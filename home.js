(async () => {
  'use strict';
  // Old links sent students to index.html?next=… to sign in. Sign-in now lives on signin.html.
  if (new URLSearchParams(location.search).has('next')) {
    location.replace(`signin.html${location.search}`);
    return;
  }
  // Hide the hero photo frame if the image file is missing, instead of showing a broken image.
  const heroPhoto = document.getElementById('heroPhoto');
  function hideHeroPhoto() { heroPhoto.closest('figure').hidden = true; }
  if (heroPhoto) {
    if (heroPhoto.complete && heroPhoto.naturalWidth === 0) hideHeroPhoto();
    else heroPhoto.addEventListener('error', hideHeroPhoto, { once: true });
  }
  const auth = window.SubletAuth;
  if (!auth) return;
  const link = document.getElementById('homeAccountLink');
  try {
    const account = await auth.ready;
    if (!account) return;
    link.textContent = 'Sign out';
    link.href = 'index.html';
    link.addEventListener('click', event => { event.preventDefault(); auth.signOut(); });
    document.getElementById('searchNote').hidden = true;
  } catch (_) {
    // Signed-out state stays: the Sign in link still works.
  }
})();
