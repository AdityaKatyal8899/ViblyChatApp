// chat.js
// Assumes socket.io is available at /socket.io/socket.io.js
// Uses the backend routes: /gen_room_id, /get_history, /add_friend, /friend_requests, /friend_request/respond, /get_profile

const socket = io(); // connects to same origin
let currentRoom = null;
let currentFriend = null;
let userProfile = null;

const friendsListEl = document.getElementById('friendsList');
const messagesEl = document.getElementById('messages');
const messagesWrap = document.getElementById('messagesWrap');
const chatHeaderContent = document.getElementById('chatHeaderContent');
const emptyPlaceholder = document.getElementById('emptyPlaceholder');
const messageInput = document.getElementById('messageInput');
const sendBtn = document.getElementById('sendBtn');

const addFriendForm = document.getElementById('addFriendForm');
const addFriendInput = document.getElementById('addFriendInput');
const friendSearch = document.getElementById('friendSearch');

const friendReqBtn = document.getElementById('friendReqBtn');
const friendReqDropdown = document.getElementById('friendReqDropdown');
const requestsContainer = document.getElementById('requestsContainer');
const reqBadge = document.getElementById('reqBadge');
const closeReqBtn = document.getElementById('closeReqBtn');

const profileBtn = document.getElementById('profileBtn');
const sidebarAvatar = document.getElementById('sidebarAvatar');

document.addEventListener('DOMContentLoaded', init);

async function init() {
  bindUI();
  await loadProfile();
  await loadFriends();
  loadFriendRequests();
  renderEmptyState();
  // socket handlers
  socket.on('connect', () => {
    console.log('socket connected', socket.id);
  });

  // Server broadcasts messages (including to sender because server used include_self=True).
  socket.on('message', handleIncomingMessage);

  // If server sends friend-request events (optional)
  socket.on('friend_request', (data) => {
    console.log('new friend request event', data);
    loadFriendRequests();
  });

  // If server notifies about friend updates
  socket.on('friend_update', () => {
    loadFriends();
  });
}

function bindUI() {
  sendBtn.addEventListener('click', sendMessage);
  messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });

  addFriendForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = addFriendInput.value.trim();
    if (!email) return;
    try {
      const res = await fetch('/add_friend', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({email})
      });
      const j = await res.json();
      if (res.ok) {
        addFriendInput.value = '';
        toast('Friend request sent', 'success');
      } else {
        toast(j.error || 'Failed to send request', 'error');
      }
    } catch (err) {
      console.error(err);
      toast('Failed to send request', 'error');
    }
  });

  friendReqBtn.addEventListener('click', toggleReqDropdown);
  closeReqBtn.addEventListener('click', hideReqDropdown);
  profileBtn.addEventListener('click', () => {
    window.location.href = '/profile.html';
  });

  // simple search filter for friends
  friendSearch.addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    Array.from(friendsListEl.querySelectorAll('.friend-item')).forEach(item => {
      const name = item.dataset.name.toLowerCase();
      const email = item.dataset.email.toLowerCase();
      item.style.display = (name.includes(q) || email.includes(q)) ? '' : 'none';
    });
  });

  // click outside to close friend request dropdown
  document.addEventListener('click', (e) => {
    if (!friendReqDropdown.contains(e.target) && !friendReqBtn.contains(e.target)) {
      hideReqDropdown();
    }
  });
}

// ---------- Loading data ----------
async function loadProfile() {
  try {
    const res = await fetch('/get_profile');
    if (!res.ok) return;
    const j = await res.json();
    userProfile = j;
    if (userProfile && userProfile.avatar) {
      sidebarAvatar.src = userProfile.avatar;
    } else {
      sidebarAvatar.src = '/static/default-avatar.png';
    }
  } catch (err) {
    console.error('profile load failed', err);
  }
}

async function loadFriends() {
  // Assumes backend returns list of friends as JSON array from /get_friends or similar.
  // To be safe, attempt /get_friends then fallback to /friends
  let friends = [];
  try {
    let res = await fetch('/get_friends');
    if (!res.ok) {
      res = await fetch('/friends');
    }
    if (!res.ok) {
      // some backends may embed friends in profile
      if (userProfile && userProfile.friends) {
        friends = userProfile.friends;
      } else {
        friends = [];
      }
    } else {
      friends = await res.json();
    }
  } catch (err) {
    console.error(err);
    friends = (userProfile && userProfile.friends) || [];
  }

  renderFriendsList(friends);
}

function renderFriendsList(friends) {
  friendsListEl.innerHTML = '';
  if (!friends || friends.length === 0) {
    friendsListEl.innerHTML = `<div class="no-friends">No friends yet — add someone!</div>`;
    return;
  }
  friends.forEach(f => {
    const el = document.createElement('div');
    el.className = 'friend-item';
    el.dataset.id = f.id || f.user_id || f.uid || f.email;
    el.dataset.name = f.name || f.display_name || f.email || 'Unnamed';
    el.dataset.email = f.email || '';
    el.innerHTML = `
      <img class="avatar-sm" src="${f.avatar || '/static/default-avatar.png'}" onerror="this.src='/static/default-avatar.png'"/>
      <div class="friend-meta">
        <div class="friend-name">${escapeHtml(f.name || f.display_name || f.email)}</div>
        <div class="friend-sub">${escapeHtml(f.email || '')}</div>
      </div>
      <div class="friend-actions">
        <button class="btn tiny open-chat">Chat</button>
      </div>
    `;
    friendsListEl.appendChild(el);

    el.querySelector('.open-chat').addEventListener('click', () => {
      openChatWithFriend(f);
    });
    el.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openChatWithFriend(f);
    });
  });
}

// ---------- Chat flow ----------
async function openChatWithFriend(friend) {
  // friend should contain identifier
  currentFriend = friend;
  // generate room id from backend
  try {
    const res = await fetch('/gen_room_id', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({friend_id: friend.id || friend.user_id || friend.uid || friend.email})
    });
    if (!res.ok) {
      const j = await res.json();
      throw new Error(j.error || 'Failed to create room');
    }
    const j = await res.json();
    currentRoom = j.room_id || j.id || j.room || null;
    if (!currentRoom) throw new Error('No room_id returned');

    // join via socket
    socket.emit('join', {room: currentRoom});

    // load history
    await loadHistory(currentRoom);

    // set header
    chatHeaderContent.classList.remove('placeholder');
    chatHeaderContent.innerHTML = `
      <div class="chat-head-left">
        <img class="avatar-sm" src="${friend.avatar || '/static/default-avatar.png'}" />
        <div class="chat-head-meta">
          <div class="h-poppins">${escapeHtml(friend.name || friend.display_name || friend.email)}</div>
          <div class="small">${escapeHtml(friend.email || '')}</div>
        </div>
      </div>
    `;
    showMessagesPanel();
  } catch (err) {
    console.error('openChat error', err);
    toast(err.message || 'Failed to open chat', 'error');
  }
}

async function loadHistory(room_id) {
  try {
    const res = await fetch('/get_history', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({room_id})
    });
    if (!res.ok) {
      const j = await res.json();
      throw new Error(j.error || 'Failed to load history');
    }
    const j = await res.json();
    // expects array of messages [{sender_id, text, ts, sender_name}]
    messagesEl.innerHTML = '';
    if (!j || !Array.isArray(j) || j.length === 0) {
      messagesEl.innerHTML = `<div class="no-messages">No messages yet — say hi 👋</div>`;
    } else {
      j.forEach(msg => renderMessage(msg, false));
      // scroll to bottom
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
    hideEmptyState();
  } catch (err) {
    console.error(err);
    toast('Failed to load messages', 'error');
  }
}

function handleIncomingMessage(msg) {
  // msg expected to have: {room_id, sender_id, sender_name, text, ts}
  if (!currentRoom || msg.room_id !== currentRoom) {
    // optionally, show new message notification in friend list
    highlightFriendFromMessage(msg);
    return;
  }
  renderMessage(msg, true);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function renderMessage(msg, animate = true) {
  // Determine sent vs received
  const meId = userProfile && (userProfile.id || userProfile.user_id || userProfile.email);
  const isMine = (msg.sender_id === meId) || (msg.sender_email && userProfile && msg.sender_email === userProfile.email);
  const wrap = document.createElement('div');
  wrap.className = 'message-row ' + (isMine ? 'msg-sent' : 'msg-recv');
  if (animate) wrap.classList.add('fade-in');

  const time = msg.ts ? formatTs(msg.ts) : '';
  wrap.innerHTML = `
    <div class="bubble">
      ${!isMine ? `<div class="sender small">${escapeHtml(msg.sender_name || msg.sender || '')}</div>` : ''}
      <div class="bubble-text">${escapeHtml(msg.text)}</div>
      <div class="time small">${escapeHtml(time)}</div>
    </div>
  `;
  messagesEl.appendChild(wrap);
}

// ---------- Sending (important: we DO NOT append locally to avoid duplicate caused by include_self=True) ----------
async function sendMessage() {
  const text = messageInput.value.trim();
  if (!text || !currentRoom) return;
  // emit to server and let server broadcast (including self)
  socket.emit('send_message', {
    room: currentRoom,
    text
  });
  messageInput.value = '';
  // do NOT append locally here to avoid duplicates when server uses include_self=True.
  // If your server does NOT emit to sender, then uncomment a local render:
  // renderMessage({sender_id: userProfile.id, text, sender_name: userProfile.name, ts: Date.now()}, true);
}

// ---------- Friend requests ----------
async function loadFriendRequests() {
  try {
    const res = await fetch('/friend_requests');
    if (!res.ok) {
      // server may return 204 or {} if none
      const j = await res.json().catch(()=>({}));
      if (!j || !Array.isArray(j)) {
        requestsContainer.innerHTML = `<div class="no-requests">No friend requests</div>`;
        reqBadge.classList.add('hidden');
        return;
      }
    }
    const j = await res.json();
    renderFriendRequests(j || []);
  } catch (err) {
    console.error(err);
    requestsContainer.innerHTML = `<div class="no-requests">No friend requests</div>`;
    reqBadge.classList.add('hidden');
  }
}

function renderFriendRequests(reqs) {
  requestsContainer.innerHTML = '';
  if (!reqs || reqs.length === 0) {
    requestsContainer.innerHTML = `<div class="no-requests">No friend requests</div>`;
    reqBadge.classList.add('hidden');
    return;
  }
  reqBadge.textContent = reqs.length;
  reqBadge.classList.remove('hidden');

  reqs.forEach(r => {
    const el = document.createElement('div');
    el.className = 'request-item';
    el.innerHTML = `
      <img class="avatar-sm" src="${r.avatar || '/static/default-avatar.png'}" />
      <div class="req-meta">
        <div class="req-name">${escapeHtml(r.name || r.email)}</div>
        <div class="small">${escapeHtml(r.email || '')}</div>
      </div>
      <div class="req-actions">
        <button class="btn tiny accept">Accept</button>
        <button class="btn tiny ghost reject">Reject</button>
      </div>
    `;
    requestsContainer.appendChild(el);

    el.querySelector('.accept').addEventListener('click', () => respondRequest(r.id, 'accept'));
    el.querySelector('.reject').addEventListener('click', () => respondRequest(r.id, 'reject'));
  });
}

async function respondRequest(request_id, action) {
  try {
    const res = await fetch('/friend_request/respond', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({request_id, action})
    });
    const j = await res.json();
    if (res.ok) {
      toast(`Request ${action}ed`, 'success');
      loadFriendRequests();
      loadFriends();
    } else {
      toast(j.error || 'Failed', 'error');
    }
  } catch (err) {
    console.error(err);
    toast('Failed to respond', 'error');
  }
}

function toggleReqDropdown() {
  if (friendReqDropdown.classList.contains('hidden')) {
    friendReqDropdown.classList.remove('hidden');
    friendReqDropdown.setAttribute('aria-hidden', 'false');
    loadFriendRequests();
  } else {
    hideReqDropdown();
  }
}

function hideReqDropdown() {
  friendReqDropdown.classList.add('hidden');
  friendReqDropdown.setAttribute('aria-hidden', 'true');
}

// ---------- UI helpers ----------
function renderEmptyState() {
  messagesWrap.classList.add('empty');
  emptyPlaceholder.style.display = '';
  messagesEl.style.display = 'none';
  chatHeaderContent.classList.add('placeholder');
  chatHeaderContent.innerHTML = `✨ Select a chat to start messaging`;
}

function hideEmptyState() {
  messagesWrap.classList.remove('empty');
  emptyPlaceholder.style.display = 'none';
  messagesEl.style.display = '';
}

function showMessagesPanel() {
  hideEmptyState();
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function highlightFriendFromMessage(msg) {
  // naive: highlight friend in list if exists
  const friendItem = Array.from(friendsListEl.querySelectorAll('.friend-item')).find(it => {
    return (it.dataset.id && msg.sender_id && it.dataset.id == msg.sender_id) ||
           (it.dataset.email && msg.sender_email && it.dataset.email === msg.sender_email);
  });
  if (friendItem) {
    friendItem.classList.add('unread');
    setTimeout(()=>friendItem.classList.remove('unread'), 4000);
  }
}

// ---------- Utilities ----------
function escapeHtml(unsafe) {
  if (unsafe === null || unsafe === undefined) return '';
  return String(unsafe)
    .replaceAll('&','&amp;')
    .replaceAll('<','&lt;')
    .replaceAll('>','&gt;')
    .replaceAll('"','&quot;')
    .replaceAll("'",'&#039;');
}

function formatTs(ts) {
  const d = new Date(ts);
  return d.toLocaleString(); // will be user's browser locale
}

function toast(msg, type='info') {
  // simple browser alert replacement
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(()=>el.classList.add('visible'), 10);
  setTimeout(()=>el.classList.remove('visible'), 2800);
  setTimeout(()=>el.remove(), 3200);
}
