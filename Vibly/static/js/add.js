document.addEventListener("DOMContentLoaded", () => {
    const searchInput = document.querySelector(".search-users-input");
    const searchBtn = document.querySelector(".search-btn");
    const resultList = document.querySelector(".search-results-list");
    const addContainer = document.getElementById('add-container');
    const sidebarEl = document.querySelector('.sidebar');
    const usernameSlug = addContainer?.dataset?.username || '';
    const socket = window.io ? io() : null;
    let selfEmail = null;

    // ✅ Reset demo entries
    if (resultList) resultList.innerHTML = "";

    /* ------------------ Toast Utility ------------------ */
    function ensureToastStyles() {
        if (document.getElementById('toast-styles')) return;
        const style = document.createElement('style');
        style.id = 'toast-styles';
        style.textContent = `
          .toast-container { position: fixed; right: 20px; bottom: 20px; z-index: 9999; display: flex; flex-direction: column; gap: 10px; }
          .toast { background: rgba(0,0,0,0.85); color: #fff; padding: 12px 16px; border-radius: 10px; box-shadow: 0 6px 18px rgba(0,0,0,0.3); min-width: 220px; animation: fadeInUp 0.25s ease-out; font-family: 'Open Sans', sans-serif; }
          .toast.success { border-left: 5px solid #00f5d4; }
          .toast.error { border-left: 5px solid #ff4d6d; }
          .toast.pending { border-left: 5px solid #ffc107; }
        `;
        document.head.appendChild(style);
    }
    function showToast(message, type = 'success', timeout = 2500) {
        ensureToastStyles();
        let container = document.querySelector('.toast-container');
        if (!container) {
            container = document.createElement('div');
            container.className = 'toast-container';
            document.body.appendChild(container);
        }
        const t = document.createElement('div');
        t.className = `toast ${type}`;
        t.textContent = message;
        container.appendChild(t);
        setTimeout(() => { t.remove(); if (!container.children.length) container.remove(); }, timeout);
    }

    /* ------------------ Profile + Sidebar ------------------ */
    async function loadSelfEmail() {
        if (!usernameSlug) return null;
        try {
            const res = await fetch(`/profile/${encodeURIComponent(usernameSlug)}`);
            if (!res.ok) return null;
            const data = await res.json();
            renderSidebarProfile(data);
            return data.email || null;
        } catch (_) { return null; }
    }

    function renderSidebarProfile(profile) {
        if (!sidebarEl || !profile) return;
        if (document.querySelector('.sidebar-profile')) return;
        const card = document.createElement('div');
        card.className = 'sidebar-profile';
        const imgSrc = profile.profile_pic || 'https://i.pravatar.cc/44';
        const name = profile.name || profile.email || 'User';
        const email = profile.email || '';
        card.innerHTML = `
          <img src="${imgSrc}" alt="me">
          <div class="profile-meta">
            <div class="profile-name">${name}</div>
            <div class="profile-email">${email}</div>
          </div>
          <button class="logout-btn" style="margin-left:auto;">Logout</button>
        `;
        const header = sidebarEl.querySelector('.sidebar-header');
        sidebarEl.insertBefore(card, header || sidebarEl.firstChild);
        card.querySelector('.logout-btn')?.addEventListener('click', () => {
            window.location.href = '/logout';
        });
    }

    /* ------------------ Search Users ------------------ */
    function renderResult(users) {
        resultList.innerHTML = "";
        if (users.length === 0) {
            resultList.innerHTML = "<p>No users found</p>";
            return;
        }
        users.forEach(user => {
            const div = document.createElement("div");
            div.classList.add("search-result");
            div.innerHTML = `
                <img class="result-avatar" src="${user.profile_pic || 'https://i.pravatar.cc/40'}" alt="user avatar">
                <div class="result-info">
                    <h4>${user.name}</h4>
                    <span class="user-id">${user.email}</span>
                </div>
                <button class="add-btn">Add</button>
            `;
            const addBtn = div.querySelector(".add-btn");
            addBtn.addEventListener("click", () => sendFriendRequest(user.email, addBtn));
            resultList.appendChild(div);
        });
    }

    async function searchUsers(query) {
        try {
            const res = await fetch(`/search_user?q=${encodeURIComponent(query)}`);
            const data = await res.json();
            renderResult(data.users || []);
        } catch (err) {
            console.error("Error searching users:", err);
            showToast("Search failed", "error");
        }
    }

    async function sendFriendRequest(email, btn) {
        try {
            const res = await fetch("/send_request", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email })
            });
            const data = await res.json();
            if (res.ok && data.status === "success") {
                btn.textContent = "Request Sent";
                btn.disabled = true;
                btn.classList.replace("add-btn", "request-pending-btn");
                showToast('Friend request sent');
            } else {
                const msg = (data && data.message) || "Failed to send request";
                btn.textContent = msg;
                btn.disabled = true;
                btn.classList.replace("add-btn", "request-pending-btn");
                showToast(msg.includes("already") ? msg : "Failed", msg.includes("already") ? "pending" : "error");
            }
        } catch (err) {
            console.error("Error sending request:", err);
            showToast('Network error', 'error');
        }
    }

    // Debounced search
    let debounceT;
    function debouncedSearch() {
        clearTimeout(debounceT);
        debounceT = setTimeout(() => {
            const query = searchInput.value.trim();
            if (query) {
                searchUsers(query);
            } else {
                resultList.innerHTML = "";
            }
        }, 300);
    }

    searchBtn.addEventListener("click", () => {
        const query = searchInput.value.trim();
        if (query) searchUsers(query);
    });
    searchInput.addEventListener("input", debouncedSearch);
    searchInput.addEventListener("keypress", e => {
        if (e.key === "Enter") {
            e.preventDefault();
            const query = searchInput.value.trim();
            if (query) searchUsers(query);
        }
    });

    /* ------------------ Friend Requests Modal ------------------ */
    const modal = document.getElementById("friend-requests-modal");
    const modalClose = modal.querySelector(".modal-close");
    const requestsList = modal.querySelector(".requests-list");
    const friendRequestsBtn = document.querySelector(".friend-requests-btn");

    friendRequestsBtn.addEventListener("click", async () => {
        modal.classList.remove("hidden");
        await loadFriendRequests();
    });
    modalClose.addEventListener("click", () => modal.classList.add("hidden"));

    async function loadFriendRequests() {
        try {
            const res = await fetch("/friend_requests");
            const data = await res.json();
            requestsList.innerHTML = "";
            if (!data.requests || data.requests.length === 0) {
                requestsList.innerHTML = "<p class='no-requests'>No pending requests</p>";
                return;
            }
            data.requests.forEach(req => {
                const div = document.createElement("div");
                div.className = "request-item";
                div.innerHTML = `
                  <img src="${req.profile_pic || 'https://i.pravatar.cc/40'}" alt="avatar">
                  <div class="request-info">
                      <strong>${req.name}</strong>
                      <span>${req.email}</span>
                  </div>
                  <div class="request-actions">
                      <button class="accept-btn">Accept</button>
                      <button class="reject-btn">Reject</button>
                  </div>
                `;
                div.querySelector(".accept-btn").addEventListener("click", () => respondRequest(req.email, true, div));
                div.querySelector(".reject-btn").addEventListener("click", () => respondRequest(req.email, false, div));
                requestsList.appendChild(div);
            });
        } catch (err) {
            console.error("Failed to load requests", err);
            showToast("Could not load requests", "error");
        }
    }

    async function respondRequest(email, accept, rowEl) {
        try {
            const res = await fetch("/respond_request", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, accept })
            });
            const data = await res.json();
            if (res.ok && data.status === "success") {
                rowEl.remove();
                showToast(accept ? "Friend request accepted" : "Rejected", "success");
            } else {
                showToast("Action failed", "error");
            }
        } catch (err) {
            showToast("Network error", "error");
        }
    }

    /* ------------------ Socket.IO Realtime ------------------ */
    (async function initRealtime() {
        try {
            if (!socket) return;
            selfEmail = await loadSelfEmail();
            if (selfEmail) socket.emit('user-joined', { email: selfEmail });
            socket.on('friend-request', data => {
                const { from, email } = data || {};
                if (email !== selfEmail) return;
                showToast(`New friend request from ${from}`, "pending");
            });
        } catch (_) {}
    })();
});
