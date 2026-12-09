
import { useEffect, useMemo, useRef, useState } from "react";
import { openDB, type DBSchema } from "idb";
import {
  MessageCircle, Search, Send, LogOut, ArrowLeft,
  Wifi, WifiOff, Circle, RefreshCw, Reply, X,
  Pencil, Trash2, Pin, Check, ChevronUp, ChevronDown,
  Phone, Video, PhoneOff, Mic, MicOff, Camera, CameraOff, MoreVertical
} from "lucide-react";
import "./ChatDashboard.css";

const API = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";
const WS = API.replace(/^http/, "ws");

type User = {
  id: number;
  full_name: string;
  username: string;
};

type Contact = {
  user_id: number;
  full_name: string;
  username: string;
  profile_picture_url: string | null;
};

type LocalMessage = {
  owner_user_id: number;
  message_id: string;
  conversation_id: string;
  from_user_id: number;
  to_user_id: number;
  text: string;
  sent_at: string;
  status: "sending" | "sent" | "queued" | "delivered" | "offline" | "received" | "read";
  reply_to_message_id?: string;
  reply_to_text?: string;
  edited_at?: string;
  is_deleted?: boolean;
  reactions?: Record<string, number[]>;
  pinned?: boolean;
};

type LegacyMessage = Omit<LocalMessage, "owner_user_id">;
type AccountContact = Contact & { owner_user_id: number };

type CallMode = "audio" | "video";
type CallPhase = "incoming" | "outgoing" | "connecting" | "connected";
type ActiveCall = {
  callId: string;
  peerId: number;
  peerName: string;
  mode: CallMode;
  phase: CallPhase;
};

interface ConnectXDB extends DBSchema {
  // Legacy stores are retained only for one-time account-scoped migration.
  messages: {
    key: string;
    value: LegacyMessage;
    indexes: { "by-conversation": string };
  };
  contacts: { key: number; value: Contact };
  accountMessages: {
    key: [number, string];
    value: LocalMessage;
    indexes: {
      "by-owner": number;
      "by-owner-conversation": [number, string];
    };
  };
  accountContacts: {
    key: [number, number];
    value: AccountContact;
    indexes: { "by-owner": number };
  };
}

const database = openDB<ConnectXDB>("connectx-local", 3, {
  upgrade(db) {
    if (!db.objectStoreNames.contains("messages")) {
      const store = db.createObjectStore("messages", { keyPath: "message_id" });
      store.createIndex("by-conversation", "conversation_id");
    }
    if (!db.objectStoreNames.contains("contacts")) {
      db.createObjectStore("contacts", { keyPath: "user_id" });
    }
    if (!db.objectStoreNames.contains("accountMessages")) {
      const store = db.createObjectStore("accountMessages", {
        keyPath: ["owner_user_id", "message_id"]
      });
      store.createIndex("by-owner", "owner_user_id");
      store.createIndex("by-owner-conversation", ["owner_user_id", "conversation_id"]);
    }
    if (!db.objectStoreNames.contains("accountContacts")) {
      const store = db.createObjectStore("accountContacts", {
        keyPath: ["owner_user_id", "user_id"]
      });
      store.createIndex("by-owner", "owner_user_id");
    }
  }
});

function conversationId(a: number, b: number) {
  return [a, b].sort((x, y) => x - y).join(":");
}

function formatChatTime(value: string) {
  const date = new Date(value);
  const now = new Date();

  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  const yesterday = new Date();
  yesterday.setDate(now.getDate() - 1);

  if (date.toDateString() === yesterday.toDateString()) {
    return "Yesterday";
  }

  return date.toLocaleDateString([], {
    day: "2-digit",
    month: "short"
  });
}

function highlightSearchText(text: string, search: string) {
  const term = search.trim();

  if (!term) return text;

  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escaped})`, "gi");

  return text.split(regex).map((part, index) =>
    part.toLowerCase() === term.toLowerCase() ? (
      <mark className="search-highlight" key={index}>
        {part}
      </mark>
    ) : (
      part
    )
  );
}

function ChatDashboard({
  user,
  onLogout
}: {
  user: User;
  onLogout: () => void;
}) {
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Contact[]>([]);
  const [savedContacts, setSavedContacts] = useState<Contact[]>([]);
  const [allMessages, setAllMessages] = useState<LocalMessage[]>([]);
  const [selected, setSelected] = useState<Contact | null>(null);
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<Set<number>>(new Set());
  const [connected, setConnected] = useState(false);
  const [typing, setTyping] = useState(false);
  const [messageText, setMessageText] = useState("");
  const [replyingTo, setReplyingTo] = useState<LocalMessage | null>(null);
  const [messageSearch, setMessageSearch] = useState("");
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");

  // Search navigation
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);

  const socketRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const selectedRef = useRef<Contact | null>(null);

  // WebRTC call state is kept separate from chat history and IndexedDB.
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [openMessageMenuId, setOpenMessageMenuId] = useState<string | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [microphoneMuted, setMicrophoneMuted] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [callNotice, setCallNotice] = useState("");
  const activeCallRef = useRef<ActiveCall | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const callTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pendingIceCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);

  const token = localStorage.getItem("connectx_token");

  const contactsById = useMemo(() => {
    return new Map(savedContacts.map(contact => [
      contact.user_id,
      contact
    ]));
  }, [savedContacts]);

  const recentChats = useMemo(() => {
    const grouped = new Map<string, LocalMessage[]>();

    for (const message of allMessages) {
      const existing = grouped.get(message.conversation_id) || [];
      existing.push(message);
      grouped.set(message.conversation_id, existing);
    }

    return Array.from(grouped.entries()).map(([id, conversationMessages]) => {
      const sorted = [...conversationMessages].sort(
        (a, b) =>
          new Date(b.sent_at).getTime() - new Date(a.sent_at).getTime()
      );

      const lastMessage = sorted[0];
      const otherUserId =
        lastMessage.from_user_id === user.id
          ? lastMessage.to_user_id
          : lastMessage.from_user_id;

      const contact = contactsById.get(otherUserId) || {
        user_id: otherUserId,
        full_name: "ConnectX user",
        username: "",
        profile_picture_url: null
      };

      const unreadCount = conversationMessages.filter(
        message =>
          message.to_user_id === user.id &&
          message.status === "received"
      ).length;

      return {
        id,
        contact,
        lastMessage,
        unreadCount
      };
    }).sort(
      (a, b) =>
        new Date(b.lastMessage.sent_at).getTime() -
        new Date(a.lastMessage.sent_at).getTime()
    );
  }, [allMessages, contactsById, user.id]);

  const visibleMessages = useMemo(() => {
    const term = messageSearch.trim().toLowerCase();

    if (!term) return messages;

    return messages.filter(message =>
      !message.is_deleted &&
      message.text.toLowerCase().includes(term)
    );
  }, [messages, messageSearch]);

  const pinnedMessages = useMemo(
    () => messages.filter(message => message.pinned && !message.is_deleted),
    [messages]
  );

  // Keep the selected index valid when results change.
  const safeSearchIndex = Math.min(
    activeSearchIndex,
    Math.max(visibleMessages.length - 1, 0)
  );

  const activeSearchMessage = visibleMessages[safeSearchIndex];

  // Navigate to the next or previous search result.
  const goToSearchMatch = (direction: "up" | "down") => {
    if (visibleMessages.length === 0) return;

    setActiveSearchIndex(current => {
      if (direction === "down") {
        return (current + 1) % visibleMessages.length;
      }

      return (
        current - 1 + visibleMessages.length
      ) % visibleMessages.length;
    });
  };

  // Reset navigation whenever the search term changes.
  useEffect(() => {
    setActiveSearchIndex(0);
  }, [messageSearch, selected?.user_id]);

  // Scroll the active search result into view.
  useEffect(() => {
    if (!messageSearch.trim() || !activeSearchMessage) return;

    const timer = setTimeout(() => {
      document
        .getElementById(`message-${activeSearchMessage.message_id}`)
        ?.scrollIntoView({
          behavior: "smooth",
          block: "center"
        });
    }, 50);

    return () => clearTimeout(timer);
  }, [
    activeSearchMessage?.message_id,
    messageSearch
  ]);

  const saveContact = async (contact: Contact) => {
    const db = await database;
    await db.put("accountContacts", { ...contact, owner_user_id: user.id });

    setSavedContacts(previous => {
      const withoutContact = previous.filter(
        item => item.user_id !== contact.user_id
      );

      return [...withoutContact, contact];
    });
  };

  const replaceMessageInState = (updated: LocalMessage) => {
    setAllMessages(previous =>
      previous.map(message =>
        message.message_id === updated.message_id ? updated : message
      )
    );

    setMessages(previous =>
      previous.map(message =>
        message.message_id === updated.message_id ? updated : message
      )
    );
  };

  const persistMessageUpdate = async (updated: LocalMessage) => {
    const db = await database;
    await db.put("accountMessages", updated);
    replaceMessageInState(updated);
  };

  const markConversationRead = async (contactId: number) => {
    const db = await database;
    const id = conversationId(user.id, contactId);

    const history = await db.getAllFromIndex(
      "accountMessages",
      "by-owner-conversation",
      [user.id, id]
    );

    const unread = history.filter(
      message =>
        message.to_user_id === user.id &&
        message.status === "received"
    );

    if (unread.length === 0) return;

    for (const message of unread) {
      message.status = "read";
      await db.put("accountMessages", message);

      const socket = socketRef.current;

      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          type: "read_receipt",
          to_user_id: contactId,
          message_id: message.message_id
        }));
      }
    }

    setAllMessages(previous =>
      previous.map(message =>
        message.conversation_id === id &&
        message.to_user_id === user.id &&
        message.status === "received"
          ? { ...message, status: "read" }
          : message
      )
    );

    if (selectedRef.current?.user_id === contactId) {
      setMessages(previous =>
        previous.map(message =>
          message.to_user_id === user.id &&
          message.status === "received"
            ? { ...message, status: "read" }
            : message
        )
      );
    }
  };

  const openConversation = (contact: Contact) => {
    selectedRef.current = contact;
    setSelected(contact);
    setTyping(false);
    setMessageSearch("");
    setActiveSearchIndex(0);
    setEditingMessageId(null);
    setEditText("");
    setError("");

    void saveContact(contact);
    void markConversationRead(contact.user_id);
  };

  // Restore only this account's data. Migrate its legacy conversations once.
  useEffect(() => {
    let active = true;
    setSavedContacts([]);
    setAllMessages([]);
    setMessages([]);
    setSelected(null);
    selectedRef.current = null;
    setReplyingTo(null);

    async function loadLocalData() {
      try {
        const db = await database;
        const [legacyMessages, legacyContacts] = await Promise.all([
          db.getAll("messages"),
          db.getAll("contacts")
        ]);

        const relevantLegacy = legacyMessages.filter(message =>
          message.conversation_id.split(":").map(Number).includes(user.id)
        );
        const partnerIds = new Set<number>();

        for (const legacy of relevantLegacy) {
          const otherId = legacy.from_user_id === user.id
            ? legacy.to_user_id
            : legacy.from_user_id;
          partnerIds.add(otherId);
          const key: [number, string] = [user.id, legacy.message_id];
          const existing = await db.get("accountMessages", key);
          if (!existing) {
            await db.put("accountMessages", {
              ...legacy,
              owner_user_id: user.id
            });
          }
        }

        for (const contact of legacyContacts) {
          if (!partnerIds.has(contact.user_id)) continue;
          const key: [number, number] = [user.id, contact.user_id];
          const existing = await db.get("accountContacts", key);
          if (!existing) {
            await db.put("accountContacts", {
              ...contact,
              owner_user_id: user.id
            });
          }
        }

        const [storedContacts, storedMessages] = await Promise.all([
          db.getAllFromIndex("accountContacts", "by-owner", user.id),
          db.getAllFromIndex("accountMessages", "by-owner", user.id)
        ]);
        if (!active) return;
        setSavedContacts(storedContacts.map(({ owner_user_id: _owner, ...contact }) => contact));
        setAllMessages(storedMessages);
      } catch (loadError) {
        console.error("Local chat load error:", loadError);
        if (active) setError("Unable to load your local chat history.");
      }
    }

    void loadLocalData();
    return () => { active = false; };
  }, [user.id]);

  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  useEffect(() => {
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = remoteStream;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = remoteStream;
  }, [remoteStream, activeCall?.mode]);

  useEffect(() => {
    if (localVideoRef.current) localVideoRef.current.srcObject = localStream;
  }, [localStream]);

  const sendCallSignal = (payload: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setCallNotice("Connection lost. Reconnect before starting a call.");
      return false;
    }
    socket.send(JSON.stringify(payload));
    return true;
  };

  const releaseCallMedia = () => {
    peerConnectionRef.current?.close();
    peerConnectionRef.current = null;
    localStreamRef.current?.getTracks().forEach(track => track.stop());
    localStreamRef.current = null;
    remoteStreamRef.current = null;
    pendingIceCandidatesRef.current = [];
    setLocalStream(null);
    setRemoteStream(null);
    setMicrophoneMuted(false);
    setCameraEnabled(true);
  };

  const clearCall = () => {
    if (callTimeoutRef.current) {
      clearTimeout(callTimeoutRef.current);
      callTimeoutRef.current = null;
    }
    releaseCallMedia();
    activeCallRef.current = null;
    setActiveCall(null);
  };

  const finishCall = (notifyPeer = true) => {
    const call = activeCallRef.current;
    if (notifyPeer && call) {
      sendCallSignal({
        type: call.phase === "incoming" ? "call_reject" : "call_end",
        call_id: call.callId
      });
    }
    clearCall();
  };

  const createPeerConnection = (call: ActiveCall) => {
    peerConnectionRef.current?.close();
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }]
    });
    peerConnectionRef.current = pc;

    localStreamRef.current?.getTracks().forEach(track => {
      pc.addTrack(track, localStreamRef.current as MediaStream);
    });

    pc.onicecandidate = event => {
      if (event.candidate) {
        sendCallSignal({
          type: "call_ice_candidate",
          call_id: call.callId,
          candidate: event.candidate.toJSON()
        });
      }
    };

    pc.ontrack = event => {
      const stream = event.streams[0];
      if (stream) {
        remoteStreamRef.current = stream;
        setRemoteStream(stream);
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        setActiveCall(previous => previous ? { ...previous, phase: "connected" } : previous);
      } else if (pc.connectionState === "failed") {
        setCallNotice("Call connection failed. Your network may require a TURN relay.");
      }
    };

    return pc;
  };

  const applyPendingIceCandidates = async (pc: RTCPeerConnection) => {
    const pending = pendingIceCandidatesRef.current.splice(0);
    for (const candidate of pending) {
      try { await pc.addIceCandidate(candidate); } catch (candidateError) {
        console.warn("Unable to apply queued ICE candidate:", candidateError);
      }
    }
  };

  const startCall = async (mode: CallMode) => {
    const contact = selectedRef.current;
    if (!contact || !connected || activeCallRef.current) return;
    setCallNotice("");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: mode === "video"
      });
      localStreamRef.current = stream;
      setLocalStream(stream);

      const call: ActiveCall = {
        callId: crypto.randomUUID(),
        peerId: contact.user_id,
        peerName: contact.full_name,
        mode,
        phase: "outgoing"
      };
      activeCallRef.current = call;
      setActiveCall(call);

      if (!sendCallSignal({
        type: "call_invite",
        call_id: call.callId,
        to_user_id: contact.user_id,
        mode
      })) {
        clearCall();
      } else {
        callTimeoutRef.current = setTimeout(() => {
          if (activeCallRef.current?.callId === call.callId && activeCallRef.current.phase === "outgoing") {
            sendCallSignal({ type: "call_cancel", call_id: call.callId });
            clearCall();
            setCallNotice("No answer. You can try calling again.");
          }
        }, 30_000);
      }
    } catch (mediaError) {
      console.error("Call media permission error:", mediaError);
      setCallNotice("Allow microphone" + (mode === "video" ? " and camera" : "") + " access to make a call. Use HTTPS and check browser permissions.");
      clearCall();
    }
  };

  const acceptCall = async () => {
    const call = activeCallRef.current;
    if (!call || call.phase !== "incoming") return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: call.mode === "video"
      });
      localStreamRef.current = stream;
      setLocalStream(stream);
      createPeerConnection({ ...call, phase: "connecting" });
      activeCallRef.current = { ...call, phase: "connecting" };
      setActiveCall({ ...call, phase: "connecting" });
      sendCallSignal({ type: "call_accept", call_id: call.callId });
    } catch (mediaError) {
      console.error("Unable to accept call:", mediaError);
      setCallNotice("Allow microphone" + (call.mode === "video" ? " and camera" : "") + " access to answer.");
      finishCall(true);
    }
  };

  const toggleMicrophone = () => {
    const next = !microphoneMuted;
    localStreamRef.current?.getAudioTracks().forEach(track => { track.enabled = !next; });
    setMicrophoneMuted(next);
  };

  const toggleCamera = () => {
    const next = !cameraEnabled;
    localStreamRef.current?.getVideoTracks().forEach(track => { track.enabled = next; });
    setCameraEnabled(next);
  };

  // Keep one WebSocket connection while switching conversations.
  useEffect(() => {
    if (!token) return;

    let active = true;

    const connect = () => {
      if (!active) return;

      const socket = new WebSocket(
        `${WS}/ws/chat?token=${encodeURIComponent(token)}`
      );

      socketRef.current = socket;

      socket.onopen = () => {
        if (active) {
          setConnected(true);
          setError("");
        }
      };

      socket.onclose = () => {
        if (!active) return;

        setConnected(false);
        if (activeCallRef.current) {
          clearCall();
          setCallNotice("Call disconnected because the server connection was lost.");
        }
        reconnectRef.current = setTimeout(connect, 2000);
      };

      socket.onerror = () => {
        if (active) setConnected(false);
      };

      socket.onmessage = async event => {
        if (!active) return;
        try {
          const data = JSON.parse(event.data);

          if (data.type === "incoming_call") {
            if (activeCallRef.current) {
              socket.send(JSON.stringify({ type: "call_busy", call_id: data.call_id }));
            } else {
              const incomingCall: ActiveCall = {
                callId: data.call_id,
                peerId: data.from_user_id,
                peerName: data.from_name || "ConnectX user",
                mode: data.mode === "video" ? "video" : "audio",
                phase: "incoming"
              };
              activeCallRef.current = incomingCall;
              setActiveCall(incomingCall);
              setCallNotice("");
            }
          }

          if (data.type === "call_ringing") {
            setActiveCall(previous => previous?.callId === data.call_id
              ? { ...previous, phase: "outgoing" } : previous);
          }

          if (data.type === "call_accepted") {
            if (callTimeoutRef.current) { clearTimeout(callTimeoutRef.current); callTimeoutRef.current = null; }
            const call = activeCallRef.current;
            if (call?.callId === data.call_id) {
              const pc = createPeerConnection({ ...call, phase: "connecting" });
              activeCallRef.current = { ...call, phase: "connecting" };
              setActiveCall({ ...call, phase: "connecting" });
              void (async () => {
                try {
                  const offer = await pc.createOffer();
                  await pc.setLocalDescription(offer);
                  sendCallSignal({ type: "call_offer", call_id: call.callId, description: pc.localDescription });
                } catch (offerError) {
                  console.error("Unable to create call offer:", offerError);
                  setCallNotice("Unable to establish the call.");
                }
              })();
            }
          }

          if (data.type === "call_offer") {
            const call = activeCallRef.current;
            if (call?.callId === data.call_id && data.description) {
              void (async () => {
                try {
                  const pc = peerConnectionRef.current || createPeerConnection({ ...call, phase: "connecting" });
                  await pc.setRemoteDescription(new RTCSessionDescription(data.description));
                  await applyPendingIceCandidates(pc);
                  const answer = await pc.createAnswer();
                  await pc.setLocalDescription(answer);
                  sendCallSignal({ type: "call_answer", call_id: call.callId, description: pc.localDescription });
                } catch (offerError) {
                  console.error("Unable to process call offer:", offerError);
                  setCallNotice("Unable to answer the call connection.");
                }
              })();
            }
          }

          if (data.type === "call_answer") {
            const call = activeCallRef.current;
            const pc = peerConnectionRef.current;
            if (call?.callId === data.call_id && pc && data.description) {
              void pc.setRemoteDescription(new RTCSessionDescription(data.description))
                .then(() => applyPendingIceCandidates(pc))
                .catch(answerError => {
                  console.error("Unable to process call answer:", answerError);
                  setCallNotice("Unable to complete the call connection.");
                });
            }
          }

          if (data.type === "call_ice_candidate") {
            const call = activeCallRef.current;
            const pc = peerConnectionRef.current;
            if (call?.callId === data.call_id && data.candidate) {
              if (pc?.remoteDescription) {
                void pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(candidateError =>
                  console.warn("Unable to add ICE candidate:", candidateError)
                );
              } else {
                pendingIceCandidatesRef.current.push(data.candidate);
              }
            }
          }

          if (data.type === "call_rejected" || data.type === "call_busy" || data.type === "call_unavailable") {
            if (activeCallRef.current?.callId === data.call_id) {
              setCallNotice(data.type === "call_rejected" ? "The user declined your call." : data.type === "call_busy" ? "The user is already on another call." : "The user is offline or unavailable.");
              clearCall();
            }
          }

          if (data.type === "call_ended") {
            if (activeCallRef.current?.callId === data.call_id) {
              clearCall();
              setCallNotice("Call ended.");
            }
          }

          if (data.type === "call_error") {
            if (!data.call_id || activeCallRef.current?.callId === data.call_id) {
              setCallNotice(data.detail || "Unable to process the call request.");
              if (activeCallRef.current?.callId === data.call_id) clearCall();
            }
          }

          if (data.type === "presence_snapshot") {
            setOnlineUsers(new Set(data.online_user_ids || []));
          }

          if (data.type === "presence") {
            setOnlineUsers(previous => {
              const next = new Set(previous);

              if (data.status === "online") next.add(data.user_id);
              else next.delete(data.user_id);

              return next;
            });
          }

          if (data.type === "message") {
            const activeContact = selectedRef.current;

            const isCurrentConversation =
              activeContact?.user_id === data.from_user_id;

            const incoming: LocalMessage = {
              owner_user_id: user.id,
              message_id: data.message_id,
              conversation_id: conversationId(user.id, data.from_user_id),
              from_user_id: data.from_user_id,
              to_user_id: data.to_user_id,
              text: data.text,
              sent_at: data.sent_at,
              status: isCurrentConversation ? "read" : "received",
              reply_to_message_id: data.reply_to_message_id,
              reply_to_text: data.reply_to_text
            };

            const db = await database;
            await db.put("accountMessages", incoming);

            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({
                type: "message_ack",
                message_id: incoming.message_id
              }));
            }

            setAllMessages(previous => [
              ...previous.filter(
                message => message.message_id !== incoming.message_id
              ),
              incoming
            ]);

            if (isCurrentConversation) {
              setMessages(previous => [
                ...previous.filter(
                  message => message.message_id !== incoming.message_id
                ),
                incoming
              ]);

              if (socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({
                  type: "read_receipt",
                  to_user_id: data.from_user_id,
                  message_id: data.message_id
                }));
              }
            }

            const contact: Contact = {
              user_id: data.from_user_id,
              full_name: data.from_name || "ConnectX user",
              username: "",
              profile_picture_url: null
            };

            const existingContact = await db.get(
              "accountContacts",
              [user.id, data.from_user_id]
            );

            await saveContact({
              ...contact,
              ...(existingContact || {}),
              full_name: data.from_name ||
                existingContact?.full_name ||
                "ConnectX user"
            });
          }

          if (data.type === "delivery_status") {
            const db = await database;
            const existing = await db.get("accountMessages", [user.id, data.message_id]);

            if (existing) {
              existing.status = data.status === "delivered"
                ? "delivered"
                : data.status === "queued"
                  ? "queued"
                  : "offline";

              await db.put("accountMessages", existing);

              setAllMessages(previous =>
                previous.map(message =>
                  message.message_id === existing.message_id
                    ? existing
                    : message
                )
              );

              setMessages(previous =>
                previous.map(message =>
                  message.message_id === existing.message_id
                    ? existing
                    : message
                )
              );
            }
          }

          if (data.type === "read_receipt") {
            const db = await database;
            const existing = await db.get("accountMessages", [user.id, data.message_id]);

            if (
              existing &&
              existing.from_user_id === user.id &&
              existing.to_user_id === data.from_user_id
            ) {
              existing.status = "read";
              await db.put("accountMessages", existing);

              setAllMessages(previous =>
                previous.map(message =>
                  message.message_id === existing.message_id
                    ? existing
                    : message
                )
              );

              setMessages(previous =>
                previous.map(message =>
                  message.message_id === existing.message_id
                    ? existing
                    : message
                )
              );
            }
          }

          if (
            data.type === "message_edit" ||
            data.type === "message_delete" ||
            data.type === "message_reaction"
          ) {
            const db = await database;
            const existing = await db.get("accountMessages", [user.id, data.message_id]);

            const isAuthorChange =
              existing &&
              existing.from_user_id === data.from_user_id &&
              existing.to_user_id === user.id;

            const isValidReaction =
              existing &&
              data.type === "message_reaction" &&
              data.to_user_id === user.id &&
              data.from_user_id !== user.id &&
              [existing.from_user_id, existing.to_user_id].includes(data.from_user_id);

            if (isAuthorChange || isValidReaction) {
              let updated: LocalMessage = { ...existing };

              if (data.type === "message_edit") {
                updated.text = data.text;
                updated.edited_at = data.edited_at;
              } else if (data.type === "message_delete") {
                updated.is_deleted = true;
                updated.text = "";
              } else {
                const reactions = { ...(updated.reactions || {}) };
                const users = new Set(reactions[data.emoji] || []);

                if (data.action === "add") users.add(data.from_user_id);
                else users.delete(data.from_user_id);

                if (users.size > 0) reactions[data.emoji] = Array.from(users);
                else delete reactions[data.emoji];

                updated.reactions = reactions;
              }

              await db.put("accountMessages", updated);
              replaceMessageInState(updated);
            }
          }

          if (
            data.type === "typing" &&
            data.from_user_id === selectedRef.current?.user_id
          ) {
            setTyping(Boolean(data.is_typing));
          }

          if (data.type === "error") {
            setError(data.detail || "A chat error occurred.");
          }
        } catch {
          setError("Unable to process a server message.");
        }
      };
    };

    connect();

    return () => {
      active = false;

      if (reconnectRef.current) {
        clearTimeout(reconnectRef.current);
      }

      if (typingRef.current) {
        clearTimeout(typingRef.current);
      }

      if (activeCallRef.current) {
        const call = activeCallRef.current;
        socketRef.current?.readyState === WebSocket.OPEN && socketRef.current.send(JSON.stringify({ type: "call_end", call_id: call.callId }));
        clearCall();
      }
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [token, user.id]);

  // Search people without replacing recent chats.
  useEffect(() => {
    const term = query.trim();

    if (!term) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;

    const timer = setTimeout(async () => {
      setSearching(true);
      setError("");

      try {
        const response = await fetch(
          `${API}/api/users/search?q=${encodeURIComponent(term)}`,
          {
            headers: { Authorization: `Bearer ${token}` }
          }
        );

        if (!response.ok) throw new Error("User search failed.");

        const results: Contact[] = await response.json();

        if (!cancelled) {
          setSearchResults(results);

          const db = await database;

          for (const contact of results) {
            await db.put("accountContacts", { ...contact, owner_user_id: user.id });
          }

          if (!cancelled) {
            setSavedContacts(previous => {
              const merged = new Map(
                previous.map(contact => [contact.user_id, contact])
              );

              results.forEach(contact =>
                merged.set(contact.user_id, contact)
              );

              return Array.from(merged.values());
            });
          }
        }
      } catch {
        if (!cancelled) {
          setError("Unable to search users. Please try again.");
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, token, user.id]);

  // Load selected conversation from IndexedDB.
  useEffect(() => {
    let cancelled = false;

    async function loadHistory() {
      if (!selected) {
        setMessages([]);
        return;
      }

      const db = await database;

      const history = await db.getAllFromIndex(
        "accountMessages",
        "by-owner-conversation",
        [user.id, conversationId(user.id, selected.user_id)]
      );

      history.sort(
        (a, b) =>
          new Date(a.sent_at).getTime() -
          new Date(b.sent_at).getTime()
      );

      if (!cancelled) {
        setMessages(history);
        void markConversationRead(selected.user_id);
      }
    }

    void loadHistory();

    return () => {
      cancelled = true;
    };
  }, [selected?.user_id, user.id]);

  useEffect(() => {
    if (!messageSearch.trim()) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, messageSearch]);

  const sendTyping = (isTyping: boolean) => {
    const socket = socketRef.current;
    const contact = selectedRef.current;

    if (socket?.readyState === WebSocket.OPEN && contact) {
      socket.send(JSON.stringify({
        type: "typing",
        to_user_id: contact.user_id,
        is_typing: isTyping
      }));
    }
  };

  const handleTextChange = (value: string) => {
    setMessageText(value);
    sendTyping(true);

    if (typingRef.current) clearTimeout(typingRef.current);

    typingRef.current = setTimeout(() => {
      sendTyping(false);
    }, 900);
  };

  const startEditingMessage = (message: LocalMessage) => {
    if (message.from_user_id !== user.id || message.is_deleted) return;

    setEditingMessageId(message.message_id);
    setEditText(message.text);
  };

  const saveEditedMessage = async (event: React.FormEvent) => {
    event.preventDefault();

    const message = messages.find(item => item.message_id === editingMessageId);
    const contact = selectedRef.current;
    const socket = socketRef.current;
    const text = editText.trim();

    if (!message || !contact || !text || !socket || socket.readyState !== WebSocket.OPEN) return;

    const updated: LocalMessage = {
      ...message,
      text,
      edited_at: new Date().toISOString()
    };

    await persistMessageUpdate(updated);

    socket.send(JSON.stringify({
      type: "message_edit",
      to_user_id: contact.user_id,
      message_id: message.message_id,
      text
    }));

    setEditingMessageId(null);
    setEditText("");
  };

  const deleteMessage = async (message: LocalMessage) => {
    const contact = selectedRef.current;
    const socket = socketRef.current;

    if (
      message.from_user_id !== user.id ||
      message.is_deleted ||
      !contact ||
      !socket ||
      socket.readyState !== WebSocket.OPEN
    ) return;

    if (!window.confirm("Delete this message for both participants?")) return;

    await persistMessageUpdate({
      ...message,
      text: "",
      is_deleted: true
    });

    socket.send(JSON.stringify({
      type: "message_delete",
      to_user_id: contact.user_id,
      message_id: message.message_id
    }));
  };

  const toggleReaction = async (message: LocalMessage, emoji: string) => {
    const contact = selectedRef.current;
    const socket = socketRef.current;

    if (
      !contact ||
      !socket ||
      socket.readyState !== WebSocket.OPEN ||
      message.is_deleted
    ) return;

    const reactions = { ...(message.reactions || {}) };
    const users = new Set(reactions[emoji] || []);

    const action = users.has(user.id) ? "remove" : "add";

    if (action === "add") users.add(user.id);
    else users.delete(user.id);

    if (users.size > 0) reactions[emoji] = Array.from(users);
    else delete reactions[emoji];

    await persistMessageUpdate({
      ...message,
      reactions
    });

    socket.send(JSON.stringify({
      type: "message_reaction",
      to_user_id: contact.user_id,
      message_id: message.message_id,
      emoji,
      action
    }));
  };

  const togglePin = async (message: LocalMessage) => {
    if (message.is_deleted) return;

    await persistMessageUpdate({
      ...message,
      pinned: !message.pinned
    });
  };

  const sendMessage = async (event: React.FormEvent) => {
    event.preventDefault();

    const text = messageText.trim();
    const socket = socketRef.current;
    const contact = selectedRef.current;

    if (
      !text ||
      !contact ||
      !socket ||
      socket.readyState !== WebSocket.OPEN
    ) {
      return;
    }

    const message: LocalMessage = {
      owner_user_id: user.id,
      message_id: crypto.randomUUID(),
      conversation_id: conversationId(user.id, contact.user_id),
      from_user_id: user.id,
      to_user_id: contact.user_id,
      text,
      sent_at: new Date().toISOString(),
      status: "sent",
      reactions: {},
      pinned: false,
      ...(replyingTo
        ? {
            reply_to_message_id: replyingTo.message_id,
            reply_to_text: replyingTo.text
          }
        : {})
    };

    const db = await database;
    await db.put("accountMessages", message);

    setMessages(previous => [...previous, message]);
    setAllMessages(previous => [...previous, message]);

    setMessageText("");
    setReplyingTo(null);
    sendTyping(false);

    socket.send(JSON.stringify({
      type: "message",
      message_id: message.message_id,
      to_user_id: contact.user_id,
      text,
      sent_at: message.sent_at,
      reply_to_message_id: message.reply_to_message_id,
      reply_to_text: message.reply_to_text
    }));
  };

  const deleteRecentChat = async (chatId: string, contactId: number) => {
    if (!window.confirm("Delete this conversation from your recent chats on this account?")) return;

    try {
      const db = await database;
      const history = await db.getAllFromIndex(
        "accountMessages",
        "by-owner-conversation",
        [user.id, chatId]
      );
      const tx = db.transaction("accountMessages", "readwrite");
      for (const message of history) {
        await tx.store.delete([user.id, message.message_id]);
      }
      await tx.done;

      setAllMessages(previous => previous.filter(message => message.conversation_id !== chatId));
      if (selectedRef.current?.user_id === contactId) {
        selectedRef.current = null;
        setSelected(null);
        setMessages([]);
        setReplyingTo(null);
        setMessageSearch("");
        setActiveSearchIndex(0);
        setEditingMessageId(null);
        setEditText("");
      }
    } catch (deleteError) {
      console.error("Delete recent chat error:", deleteError);
      setError("Unable to delete this conversation.");
    }
  };

  const displayedContacts = query.trim()
    ? searchResults
    : [];
  const hasExistingChat = selected
    ? recentChats.some(chat => chat.contact.user_id === selected.user_id)
    : false;

  return (
    <main className="chat-app">
      <aside className={`chat-sidebar ${selected ? "sidebar-hidden" : ""}`}>
        <header className="chat-sidebar-header">
          <div className="chat-brand">
            <span className="chat-brand-icon">
              <MessageCircle />
            </span>
            <span>Connect<span>X</span></span>
          </div>

          <button
            className="chat-icon-button"
            onClick={() => {
              selectedRef.current = null;
              setSelected(null);
              setMessages([]);
              setAllMessages([]);
              setSavedContacts([]);
              setReplyingTo(null);
              setMessageText("");
              setMessageSearch("");
              setActiveSearchIndex(0);
              onLogout();
            }}
            title="Logout"
          >
            <LogOut size={19} />
          </button>
        </header>

        <div className="current-user">
          <div className="avatar">
            {user.full_name.charAt(0).toUpperCase()}
          </div>

          <div className="current-user-info">
            <strong>{user.full_name}</strong>
            <span>@{user.username}</span>
          </div>

          <span
            className={`connection-indicator ${
              connected ? "is-connected" : ""
            }`}
            title={connected ? "Connected" : "Connecting"}
          />
        </div>

        <div className="chat-search">
          <Search size={19} />
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Search people by name or username"
          />
          {searching && (
            <RefreshCw className="search-spinner" size={16} />
          )}
        </div>

        <div className="contact-list">
          {!query.trim() ? (
            <>
              <div className="contact-heading">RECENT CHATS</div>

              {recentChats.map(chat => (
                <div
                  key={chat.id}
                  className={`contact-item recent-contact-item ${
                    selected?.user_id === chat.contact.user_id ? "contact-active" : ""
                  }`}
                >
                  <button
                    type="button"
                    className="recent-contact-open"
                    onClick={() => openConversation(chat.contact)}
                  >
                    <div className="avatar contact-avatar">
                      {chat.contact.full_name.charAt(0).toUpperCase()}
                    </div>
                    <div className="contact-info recent-contact-info">
                      <div className="recent-contact-top">
                        <strong>{chat.contact.full_name}</strong>
                        <time>{formatChatTime(chat.lastMessage.sent_at)}</time>
                      </div>
                      <div className="recent-contact-bottom">
                        <span className="recent-preview">
                          {chat.lastMessage.from_user_id === user.id ? "You: " : ""}
                          {chat.lastMessage.is_deleted ? "This message was deleted" : chat.lastMessage.text}
                        </span>
                        {chat.unreadCount > 0 && (
                          <span className="unread-count">
                            {chat.unreadCount > 99 ? "99+" : chat.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                    <span className={`online-dot ${onlineUsers.has(chat.contact.user_id) ? "online" : ""}`} />
                  </button>
                  <button
                    type="button"
                    className="delete-recent-chat"
                    title={`Delete chat with ${chat.contact.full_name}`}
                    aria-label={`Delete chat with ${chat.contact.full_name}`}
                    onClick={() => void deleteRecentChat(chat.id, chat.contact.user_id)}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}

              {recentChats.length === 0 && (
                <div className="empty-contacts">
                  <MessageCircle size={25} />
                  <p>Your recent conversations will appear here.</p>
                  <span>Search for someone to start chatting.</span>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="contact-heading">PEOPLE</div>

              {displayedContacts.map(contact => (
                <button
                  key={contact.user_id}
                  className={`contact-item ${
                    selected?.user_id === contact.user_id
                      ? "contact-active"
                      : ""
                  }`}
                  onClick={() => openConversation(contact)}
                >
                  <div className="avatar contact-avatar">
                    {contact.full_name.charAt(0).toUpperCase()}
                  </div>

                  <div className="contact-info">
                    <strong>{contact.full_name}</strong>
                    <span>@{contact.username}</span>
                  </div>

                  <span
                    className={`online-dot ${
                      onlineUsers.has(contact.user_id) ? "online" : ""
                    }`}
                  />
                </button>
              ))}

              {!searching && displayedContacts.length === 0 && (
                <div className="empty-contacts">
                  <p>No matching users found.</p>
                </div>
              )}
            </>
          )}
        </div>

        <footer className="sidebar-footer">
          <span className={connected ? "footer-online" : ""}>
            {connected ? <Wifi size={15} /> : <WifiOff size={15} />}
            {connected ? "Connected" : "Reconnecting"}
          </span>
          <span>ConnectX</span>
        </footer>
      </aside>

      <section className={`chat-main ${selected ? "chat-main-visible" : ""}`}>
        {selected ? (
          <>
            <header className="conversation-header">
              <button
                className="chat-icon-button mobile-back"
                onClick={() => {
                  selectedRef.current = null;
                  setSelected(null);
                  setMessageSearch("");
                }}
                aria-label="Back to recent chats"
              >
                <ArrowLeft size={21} />
              </button>

              <div className="avatar conversation-avatar">
                {selected.profile_picture_url ? (
                  <img src={selected.profile_picture_url} alt="" />
                ) : (
                  selected.full_name.charAt(0).toUpperCase()
                )}
              </div>

              <div className="conversation-user">
                <strong>{selected.full_name}</strong>
                <span>
                  <Circle size={8} fill="currentColor" />
                  {onlineUsers.has(selected.user_id) ? "Online" : "Offline"}
                </span>
              </div>

              <div className="conversation-call-actions">
                <button type="button" className="call-action-button" title="Voice call" aria-label="Start voice call" disabled={!connected || !onlineUsers.has(selected.user_id) || !hasExistingChat || Boolean(activeCall)} onClick={() => void startCall("audio")}>
                  <Phone size={18} />
                </button>
                <button type="button" className="call-action-button" title="Video call" aria-label="Start video call" disabled={!connected || !onlineUsers.has(selected.user_id) || !hasExistingChat || Boolean(activeCall)} onClick={() => void startCall("video")}>
                  <Video size={19} />
                </button>
              </div>
            </header>

            {error && <div className="chat-error">{error}</div>}

            <div className="message-tools">
              <Search size={16} />

              <input
                value={messageSearch}
                onChange={event => setMessageSearch(event.target.value)}
                placeholder="Search messages in this conversation..."
                aria-label="Search messages in this conversation"
              />

              {messageSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setMessageSearch("");
                    setActiveSearchIndex(0);
                  }}
                  aria-label="Clear message search"
                >
                  <X size={15} />
                </button>
              )}

              <div className="search-navigation">
                <span className="search-result-count">
                  {messageSearch.trim()
                    ? visibleMessages.length > 0
                      ? `${safeSearchIndex + 1} of ${visibleMessages.length} found`
                      : "0 found"
                    : `${messages.length} messages`}
                </span>

                {messageSearch.trim() && (
                  <>
                    <button
                      type="button"
                      onClick={() => goToSearchMatch("up")}
                      disabled={visibleMessages.length === 0}
                      title="Previous match"
                      aria-label="Previous matching message"
                    >
                      <ChevronUp size={17} />
                    </button>

                    <button
                      type="button"
                      onClick={() => goToSearchMatch("down")}
                      disabled={visibleMessages.length === 0}
                      title="Next match"
                      aria-label="Next matching message"
                    >
                      <ChevronDown size={17} />
                    </button>
                  </>
                )}
              </div>
            </div>

            {pinnedMessages.length > 0 && (
              <div className="pinned-messages-panel">
                <div className="pinned-panel-title">
                  <Pin size={15} /> Pinned messages
                </div>

                <div className="pinned-message-list">
                  {pinnedMessages.map(item => (
                    <button
                      key={item.message_id}
                      type="button"
                      onClick={() =>
                        document.getElementById(`message-${item.message_id}`)
                          ?.scrollIntoView({
                            behavior: "smooth",
                            block: "center"
                          })
                      }
                    >
                      {item.text}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="message-area">
              <div className="conversation-intro">
                <div className="avatar intro-avatar">
                  {selected.full_name.charAt(0).toUpperCase()}
                </div>
                <h2>{selected.full_name}</h2>
                <p>@{selected.username}</p>
                <span>Your conversation</span>
              </div>

              {visibleMessages.map((message, index) => {
                const mine = message.from_user_id === user.id;
                const isActiveSearchMatch =
                  messageSearch.trim() &&
                  index === safeSearchIndex;

                return (
                  <div
                    key={message.message_id}
                    id={`message-${message.message_id}`}
                    className={`message-row ${
                      mine ? "message-mine" : ""
                    } ${
                      isActiveSearchMatch
                        ? "active-search-message"
                        : ""
                    }`}
                  >
                    <div className={`message-bubble ${message.is_deleted ? "message-deleted" : ""}`}>
                      {message.reply_to_message_id && (
                        <div className="reply-quote">
                          <span>
                            {mine ? "You replied to" : "Replying to"}
                          </span>
                          <p>{message.reply_to_text}</p>
                        </div>
                      )}

                      {editingMessageId === message.message_id ? (
                        <form
                          className="message-edit-form"
                          onSubmit={saveEditedMessage}
                        >
                          <textarea
                            value={editText}
                            onChange={event => setEditText(event.target.value)}
                            maxLength={4000}
                            autoFocus
                          />
                          <div>
                            <button type="submit" disabled={!editText.trim()}>
                              <Check size={14} /> Save
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMessageId(null);
                                setEditText("");
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : (
                        <p>
                          {message.is_deleted
                            ? "This message was deleted"
                            : highlightSearchText(
                                message.text,
                                messageSearch
                              )}
                        </p>
                      )}

                      {message.edited_at && !message.is_deleted && (
                        <span className="edited-label">Edited</span>
                      )}

                      {message.reactions &&
                        Object.entries(message.reactions).some(
                          ([, ids]) => ids.length > 0
                        ) && (
                          <div className="message-reactions">
                            {Object.entries(message.reactions)
                              .filter(([, ids]) => ids.length > 0)
                              .map(([emoji, ids]) => (
                                <button
                                  key={emoji}
                                  type="button"
                                  className={
                                    ids.includes(user.id)
                                      ? "reaction-chip reaction-active"
                                      : "reaction-chip"
                                  }
                                  onClick={() =>
                                    void toggleReaction(message, emoji)
                                  }
                                  title={`${ids.length} reaction${ids.length === 1 ? "" : "s"}`}
                                >
                                  {emoji} {ids.length}
                                </button>
                              ))}
                          </div>
                        )}

                      <div className="message-meta">
                        <time>
                          {new Date(message.sent_at).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit"
                          })}
                        </time>

                        {mine && (
                          <span>
                            {message.status === "read" ? "Seen ✓✓" :
                             message.status === "delivered" ? "Delivered ✓✓" :
                             message.status === "queued" ? "Queued for delivery" :
                             message.status === "sent" ? "Sent ✓" :
                             message.status === "offline" ? "Not delivered" :
                             message.status === "sending" ? "Sending..." : ""}
                          </span>
                        )}
                      </div>

                      {!message.is_deleted &&
                        editingMessageId !== message.message_id && (
                          <div className="message-menu-wrap">
                            <button
                              type="button"
                              className="message-menu-trigger"
                              aria-label="Message options"
                              aria-haspopup="menu"
                              aria-expanded={openMessageMenuId === message.message_id}
                              title="Message options"
                              onClick={() => setOpenMessageMenuId(current => current === message.message_id ? null : message.message_id)}
                            >
                              <MoreVertical size={17} />
                            </button>

                            {openMessageMenuId === message.message_id && (
                              <div className="message-options-menu" role="menu">
                                <button type="button" role="menuitem" onClick={() => {
                                  setReplyingTo(message);
                                  setOpenMessageMenuId(null);
                                  document.querySelector<HTMLInputElement>(".message-composer input")?.focus();
                                }}>
                                  <Reply size={15} /> Reply
                                </button>
                                <div className="message-menu-reactions" aria-label="Quick reactions">
                                  {["❤️", "😂", "👍", "😮", "😢", "🔥"].map(emoji => (
                                    <button type="button" key={emoji} title={`React ${emoji}`} onClick={() => {
                                      void toggleReaction(message, emoji);
                                      setOpenMessageMenuId(null);
                                    }}>{emoji}</button>
                                  ))}
                                </div>
                                <button type="button" role="menuitem" onClick={() => {
                                  void togglePin(message);
                                  setOpenMessageMenuId(null);
                                }}>
                                  <Pin size={15} /> {message.pinned ? "Unpin message" : "Pin message"}
                                </button>
                                {mine && (
                                  <>
                                    <button type="button" role="menuitem" onClick={() => {
                                      startEditingMessage(message);
                                      setOpenMessageMenuId(null);
                                    }}>
                                      <Pencil size={15} /> Edit message
                                    </button>
                                    <button type="button" role="menuitem" className="message-menu-delete" onClick={() => {
                                      setOpenMessageMenuId(null);
                                      void deleteMessage(message);
                                    }}>
                                      <Trash2 size={15} /> Delete message
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                    </div>
                  </div>
                );
              })}

              {messageSearch && visibleMessages.length === 0 && (
                <div className="empty-message-search">
                  No messages match your search.
                </div>
              )}

              {typing && (
                <div className="typing-label">Typing...</div>
              )}

              <div ref={bottomRef} />
            </div>

            <form className="message-composer" onSubmit={sendMessage}>
              {replyingTo && (
                <div className="reply-composer-preview">
                  <div>
                    <strong>
                      Replying to {replyingTo.from_user_id === user.id
                        ? "yourself"
                        : selected.full_name}
                    </strong>
                    <p>{replyingTo.text}</p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setReplyingTo(null)}
                    aria-label="Cancel reply"
                    title="Cancel reply"
                  >
                    <X size={18} />
                  </button>
                </div>
              )}

              <input
                value={messageText}
                onChange={event => handleTextChange(event.target.value)}
                onBlur={() => {
                  if (typingRef.current) clearTimeout(typingRef.current);
                  sendTyping(false);
                }}
                placeholder="Write a message..."
                maxLength={4000}
                disabled={!connected}
              />

              <button
                type="submit"
                disabled={!connected || !messageText.trim()}
                aria-label="Send message"
              >
                <Send size={19} />
              </button>
            </form>
          </>
        ) : (
          <div className="chat-placeholder">
            <div className="placeholder-icon">
              <MessageCircle size={36} />
            </div>
            <h1>Your conversations, all in one place.</h1>
            <p>
              Your recent chats will appear here. Search for someone
              to start a new conversation.
            </p>
          </div>
        )}
      </section>

      {callNotice && !activeCall && (
        <div className="call-notice" role="status">
          <span>{callNotice}</span>
          <button type="button" onClick={() => setCallNotice("")} aria-label="Dismiss call message"><X size={16} /></button>
        </div>
      )}

      {activeCall && (
        <div className="call-overlay" role="dialog" aria-modal="true" aria-label="Call controls">
          <div className={`call-panel ${activeCall.mode === "video" ? "video-call-panel" : ""}`}>
            <div className="call-panel-header">
              <span>{activeCall.mode === "video" ? "Video call" : "Voice call"}</span>
              <span className="call-phase-label">{activeCall.phase === "incoming" ? "Incoming call" : activeCall.phase === "outgoing" ? "Calling..." : activeCall.phase === "connected" ? "Connected" : "Connecting..."}</span>
            </div>

            <div className="call-person">
              <div className="call-avatar">{activeCall.peerName.charAt(0).toUpperCase()}</div>
              <h2>{activeCall.peerName}</h2>
              <p>{activeCall.phase === "incoming" ? `Incoming ${activeCall.mode} call` : activeCall.phase === "outgoing" ? "Waiting for the other person to answer" : activeCall.phase === "connected" ? "You are connected" : "Setting up your connection"}</p>
            </div>

            {activeCall.mode === "video" && (
              <div className="call-video-stage">
                <video ref={remoteVideoRef} autoPlay playsInline className="remote-call-video" />
                <video ref={localVideoRef} autoPlay muted playsInline className="local-call-video" />
                {!remoteStream && <div className="video-waiting">Waiting for video...</div>}
              </div>
            )}
            {activeCall.mode === "audio" && <audio ref={remoteAudioRef} autoPlay />}

            <div className="call-controls">
              {activeCall.phase === "incoming" ? (
                <>
                  <button type="button" className="call-control-button decline" onClick={() => finishCall(true)}><PhoneOff size={20} /><span>Decline</span></button>
                  <button type="button" className="call-control-button accept" onClick={() => void acceptCall()}><Phone size={20} /><span>Accept</span></button>
                </>
              ) : activeCall.phase === "outgoing" ? (
                <button type="button" className="call-control-button decline" onClick={() => finishCall(true)}><PhoneOff size={20} /><span>Cancel call</span></button>
              ) : (
                <>
                  <button type="button" className={`call-control-button ${microphoneMuted ? "control-active" : ""}`} onClick={toggleMicrophone}>{microphoneMuted ? <MicOff size={20} /> : <Mic size={20} />}<span>{microphoneMuted ? "Unmute" : "Mute"}</span></button>
                  {activeCall.mode === "video" && <button type="button" className={`call-control-button ${!cameraEnabled ? "control-active" : ""}`} onClick={toggleCamera}>{cameraEnabled ? <Camera size={20} /> : <CameraOff size={20} />}<span>{cameraEnabled ? "Camera off" : "Camera on"}</span></button>}
                  <button type="button" className="call-control-button decline" onClick={() => finishCall(true)}><PhoneOff size={20} /><span>End call</span></button>
                </>
              )}
            </div>
            {callNotice && <p className="call-inline-notice">{callNotice}</p>}
          </div>
        </div>
      )}
    </main>
  );
}

export default ChatDashboard;
