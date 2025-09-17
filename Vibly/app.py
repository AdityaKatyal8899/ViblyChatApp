from flask import Flask, render_template, request, session, redirect, url_for, jsonify
from flask_socketio import SocketIO, emit, join_room
from authlib.integrations.flask_client import OAuth
from dotenv import load_dotenv
from pymongo import MongoClient
from datetime import datetime
import os

# ---------------------- Setup ----------------------
load_dotenv()

app = Flask(__name__)
app.config["SECRET_KEY"] = "secret!"
socketio = SocketIO(app)

# MongoDB
client = MongoClient(os.getenv("MONGODB_URI"))
db = client["FriendsApp"]

# OAuth
oauth = OAuth(app)
google = oauth.register(
    name="google",
    client_id=os.getenv("GOOGLE_CLIENT_ID"),
    client_secret=os.getenv("GOOGLE_CLIENT_SECRET"),
    server_metadata_url="https://accounts.google.com/.well-known/openid-configuration",
    client_kwargs={"scope": "openid email profile"}
)

# ---------------------- Google OAuth ----------------------
@app.route('/')
def home():
    return render_template("auth.html")

@app.route("/login/google")
def login_google():
    redirect_uri = url_for("auth_callback", _external=True)
    return google.authorize_redirect(redirect_uri)

@app.route('/auth/google/callback')
def auth_callback():
    token = google.authorize_access_token()
    user_info = token.get('userinfo')

    session["user"] = {
        "name": user_info.get("name", "Anonymous"),
        "email": user_info.get("email")
    }

    # Save/update user in MongoDB
    # Save/update user in MongoDB, including Google profile picture
    db["users"].update_one(
        {"email": user_info.get("email")},
        {"$set": {
            "name": user_info.get("name"),
            "profile_pic": user_info.get("picture", "")
        }},
        upsert=True
    )

    username_safe = session['user']['name'].replace(" ", "_")
    return redirect(url_for("chat_interface", username=username_safe))

@app.route('/logout')
def logout():
    session.pop("user", None)
    return redirect(url_for("home"))

# ---------------------- Chat Page ----------------------
@app.route("/chat/<username>")
def chat_interface(username):
    if "user" not in session or session['user']['name'].replace(" ", "_") != username:
        return redirect(url_for("home"))
    return render_template("chat.html", username=username)

# ---------------------- Add Friends Page ----------------------
@app.route("/add")
def add_friends_page():
    if "user" not in session:
        return redirect(url_for("home"))
    username_safe = session['user']['name'].replace(" ", "_")
    return render_template("add.html", username=username_safe)

# ---------------------- Settings/Profile Page ----------------------
@app.route("/settings/<username>")
def settings_page(username):
    if "user" not in session or session['user']['name'].replace(" ", "_") != username:
        return redirect(url_for("home"))
    return render_template("profile.html", username=username)

# ---------------------- Friend Requests ----------------------
online_users = {}

@app.route("/send_request", methods=["POST"])
def send_request():
    if "user" not in session:
        return {"status": "error", "message": "Not authenticated"}, 401

    sender_email = session["user"]["email"]
    reciever_email = request.json.get("email")

    if not reciever_email:
        return {"status": "error", "message": "User not found"}, 404

    if sender_email == reciever_email:
        return {"status": "error", "message": "Can't send request to self"}, 400

    users_col = db["users"]
    reciever = users_col.find_one({"email": reciever_email})
    if not reciever:
        return {"status": "error", "message": "User not found"}, 404

    if sender_email in reciever.get('friend_requests', []):
        return {"status": "error", "message": "Request already sent"}, 400

    if sender_email in reciever.get('friends', []):
        return {"status": "error", "message": "You are already friends"}, 400

    users_col.update_one(
        {"email": reciever_email},
        {"$push": {"friend_requests": sender_email}}
    )

    # Notify if online
    receiver_sid = online_users.get(reciever_email)
    if receiver_sid:
        socketio.emit('friend-request', {"from": sender_email, "email": reciever_email}, to=receiver_sid)

    return {"status": "success", "message": "Friend Request Sent"}

@app.route("/accept_request", methods=["POST"])
def accept_request():
    if "user" not in session:
        return {"status": "error", "message": "Not authenticated"}, 401

    current_email = session["user"]["email"]
    sender_email = request.json.get("email")

    users_col = db["users"]
    user = users_col.find_one({"email": current_email})

    if sender_email not in user.get("friend_requests", []):
        return {"status": "error", "message": "No such friend request"}, 404

    # Accept request
    users_col.update_one(
        {"email": current_email},
        {"$pull": {"friend_requests": sender_email}, "$push": {"friends": sender_email}}
    )
    users_col.update_one(
        {"email": sender_email},
        {"$push": {"friends": current_email}}
    )

    # Notify both users in real-time
    receiver_sid = online_users.get(sender_email)
    if receiver_sid:
        socketio.emit('friend-accepted', {"by": current_email, "for": sender_email}, to=receiver_sid)
    me_sid = online_users.get(current_email)
    if me_sid:
        socketio.emit('friend-accepted', {"by": current_email, "for": current_email}, to=me_sid)

    return {"status": "success", "message": "Friend Request Accepted"}

@app.route("/reject_request", methods=["POST"])
def reject_request():
    if "user" not in session:
        return {"status": "error", "message": "Not authenticated"}, 401

    current_email = session["user"]["email"]
    sender_email = request.json.get("email")

    db["users"].update_one(
        {"email": current_email},
        {"$pull": {"friend_requests": sender_email}}
    )

    # Notify requester in real-time
    receiver_sid = online_users.get(sender_email)
    if receiver_sid:
        socketio.emit('friend-rejected', {"by": current_email, "for": sender_email}, to=receiver_sid)
    me_sid = online_users.get(current_email)
    if me_sid:
        socketio.emit('friend-rejected', {"by": current_email, "for": current_email}, to=me_sid)

    return {"status": "success", "message": "Friend Request Rejected"}

# ---------------------- Friendly alias routes ----------------------
@app.route("/add_friend", methods=["POST"])
def add_friend_alias():
    return send_request()

@app.route("/accept_friend", methods=["POST"])
def accept_friend_alias():
    return accept_request()

@app.route("/reject_friend", methods=["POST"])
def reject_friend_alias():
    return reject_request()

# ---------------------- Friends & Pending ----------------------
@app.route("/friends")
def get_friends():
    if "user" not in session:
        return {"status": "error", "message": "No user found"}, 401

    user_email = session["user"]["email"]
    user = db["users"].find_one({"email": user_email}, {"friends": 1, "_id": 0})
    friends_list = user.get("friends", [])
    friends_info = list(db["users"].find(
        {"email": {"$in": friends_list}},
        {"name": 1, "email": 1, "profile_pic": 1, "_id": 0}
    ))

    return {"status": "success", "friends": friends_info}

@app.route("/pending_requests")
def pending_requests():
    if "user" not in session:
        return {"status": "error", "message": "No user found"}, 401

    user_email = session["user"]["email"]
    user = db["users"].find_one({"email": user_email}, {"friend_requests": 1, "_id": 0})
    pending_list = user.get("friend_requests", [])
    senders_info = list(db["users"].find(
        {"email": {"$in": pending_list}},
        {"name": 1, "email": 1, "profile_pic": 1, "_id": 0}
    ))

    return {"status": "success", "requests": senders_info}

# ---------------------- Search Users ----------------------
@app.route("/search_user", methods=["GET"])
def search_user():
    if "user" not in session:
        return jsonify({"error": "Unauthorized"}), 401

    query = request.args.get("q", "").strip()
    if not query:
        return jsonify([])

    current_email = session['user']['email']
    users_col = db['users']

    results = list(users_col.find(
        {
            "$and": [
                {"email": {"$ne": current_email}},
                {"$or": [
                    {"name": {"$regex": query, "$options": "i"}},
                    {"user_id": {"$regex": query, "$options": "i"}}
                ]}
            ]
        },
        {"_id": 0, "name": 1, "email": 1, "user_id": 1, "profile_pic": 1}
    ))

    return jsonify({"users": results})

# ---------------------- Chat ----------------------
def gen_room_id(u1_email, u2_email):
    return "_".join(sorted([u1_email, u2_email]))

@socketio.on("user-joined")
def handle_user_joined(data):
    email = data.get("email") if isinstance(data, dict) else data
    if email:
        online_users[email] = request.sid
        print(f"{email} joined with SID {request.sid}")

@socketio.on("join-room")
def on_join(data):
    if "user" not in session:
        return
    user_email = session["user"]["email"]
    friend_email = data.get("friend_email")
    room = gen_room_id(user_email, friend_email)
    join_room(room)
    emit("room-joined", {"room": room}, to=request.sid)

@socketio.on("private-message")
def handle_private_message(data):
    if "user" not in session:
        return
    user_email = session["user"]["email"]
    friend_email = data.get("friend_email")
    message = data.get("message")
    room = gen_room_id(user_email, friend_email)

    # Save to DB
    db["messages"].insert_one({
        "room": room,
        "from": user_email,
        "to": friend_email,
        "message": message,
        "timestamp": datetime.utcnow()
    })

    emit("new-message", {
        "from": user_email,
        "to": friend_email,
        "message": message,
        "room_id": room
    }, room=room, include_self=False)

@socketio.on("disconnect")
def handle_disconnect():
    for email, sid in list(online_users.items()):
        if sid == request.sid:
            del online_users[email]
            print(f"{email} disconnected")
            break

@app.route("/chat-history/<friend_email>")
def get_history(friend_email):
    if "user" not in session:
        return jsonify({"error": "Unauthorized"}), 401

    user_email = session["user"]["email"]
    room = gen_room_id(user_email, friend_email)
    messages = list(db["messages"].find({"room": room}, {"_id": 0}).sort("timestamp", 1))
    return jsonify({"status": "success", "messages": messages})

# ---------------------- Profile ----------------------
@app.route("/profile/<username>")
def get_profile(username):
    if "user" not in session or session["user"]["name"].replace(" ", "_") != username:
        return redirect(url_for("home"))

    user = db["users"].find_one({"name": session['user']['name']})
    if not user:
        return jsonify({"error": "User not found"}), 404

    profile_data = {
        "name": user.get("name"),
        "email": user.get("email"),
        "gender": user.get("gender", ""),
        "age": user.get("age", ""),
        "bday": user.get("bday", ""),
        "profile_pic": user.get("profile_pic", "")
    }
    return jsonify(profile_data)

@app.route("/profile/update", methods=["POST"])
def update_profile():
    if "user" not in session:
        return jsonify({"error": "User not found"}), 403

    data = request.json
    result = db["users"].update_one(
        {"email": session['user']['email']},
        {"$set": {
            "name": data.get("name"),
            "gender": data.get("gender"),
            "age": data.get("age"),
            "bday": data.get("bday")
        }}
    )

    session['user']['name'] = data.get("name", session['user']['name'])
    return jsonify({"success": True, "modified_count": result.modified_count})

# ---------------------- Run ----------------------
if __name__ == "__main__":
    socketio.run(app, debug=True, host="0.0.0.0", port=5000)
