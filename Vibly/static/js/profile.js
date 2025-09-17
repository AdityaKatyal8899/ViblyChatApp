// profile.js
// Uses backend routes: /get_profile, /update_profile, /logout

document.addEventListener('DOMContentLoaded', initProfile);

async function initProfile() {
  bindUI();
  await loadProfile();
}

function bindUI() {
  document.getElementById('profileForm').addEventListener('submit', saveProfile);
  document.getElementById('logoutBtn').addEventListener('click', () => {
    window.location.href = '/logout';
  });
}

async function loadProfile() {
  try {
    const res = await fetch('/get_profile');
    if (!res.ok) throw new Error('Failed to load profile');
    const j = await res.json();
    document.getElementById('profileAvatar').src = j.avatar || '/static/default-avatar.png';
    document.getElementById('profileName').textContent = j.name || j.display_name || '—';
    document.getElementById('profileEmail').textContent = j.email || '—';
    document.getElementById('profileNameInput').value = j.name || '';
    document.getElementById('profileEmailInput').value = j.email || '';
    document.getElementById('profileAvatarInput').value = j.avatar || '';
  } catch (err) {
    console.error(err);
    toast('Failed to load profile', 'error');
  }
}

async function saveProfile(e) {
  e.preventDefault();
  const name = document.getElementById('profileNameInput').value.trim();
  const avatar = document.getElementById('profileAvatarInput').value.trim();

  try {
    const res = await fetch('/update_profile', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name, avatar})
    });
    const j = await res.json();
    if (res.ok) {
      toast('Profile updated', 'success');
      setTimeout(()=>window.location.href = '/chat.html', 800);
    } else {
      toast(j.error || 'Failed to update', 'error');
    }
  } catch (err) {
    console.error(err);
    toast('Failed to update', 'error');
  }
}

function toast(msg, type='info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(()=>el.classList.add('visible'), 10);
  setTimeout(()=>el.classList.remove('visible'), 2800);
  setTimeout(()=>el.remove(), 3200);
}
