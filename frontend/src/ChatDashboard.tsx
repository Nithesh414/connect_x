
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { openDB, type DBSchema } from "idb";
import {
  MessageCircle, Search, Send, LogOut, ArrowLeft,
  Wifi, WifiOff, RefreshCw, Reply, X,
  Pencil, Trash2, Pin, Check, CheckCheck, Clock, AlertCircle,
  ChevronUp, ChevronDown,
  Phone, Video, VideoOff, PhoneOff, PhoneMissed, Mic, MicOff, SwitchCamera,
  type LucideIcon
} from "lucide-react";
import "./ChatDashboard.css";

const API = import.meta.env.VITE_API_URL || "https://connect-x-faci.onrender.com";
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

type CallNoticeKind = "ended" | "noanswer" | "missed" | "declined" | "busy" | "unavailable" | "error";
type CallNotice = { kind: CallNoticeKind; text: string };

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

const NOTICE_META: Record<CallNoticeKind, { title: string; Icon: LucideIcon }> = {
  ended: { title: "Call ended", Icon: PhoneOff },
  noanswer: { title: "No answer", Icon: PhoneMissed },
  missed: { title: "Missed call", Icon: PhoneMissed },
  declined: { title: "Call declined", Icon: PhoneOff },
  busy: { title: "Line busy", Icon: Phone },
  unavailable: { title: "Unavailable", Icon: WifiOff },
  error: { title: "Call problem", Icon: AlertCircle }
};

const AVATAR_COLORS = [
  "#00a884", "#4a90d9", "#e0605e", "#e89b2d",
  "#8e6bd8", "#d9609a", "#4f9d69", "#cf7448"
];

function formatDayLabel(value: string) {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return "Today";

  const yesterday = new Date();
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";

  return date.toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
}

function formatCallDuration(totalSeconds: number) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function describeCall(call: ActiveCall, seconds: number) {
  const label = call.mode === "video" ? "Video call" : "Voice call";
  return seconds > 0
    ? `${label} with ${call.peerName} · ${formatCallDuration(seconds)}`
    : `${label} with ${call.peerName}`;
}

function Avatar({
  name, id, src, online, className = ""
}: {
  name: string;
  id: number;
  src?: string | null;
  online?: boolean;
  className?: string;
}) {
  const color = AVATAR_COLORS[Math.abs(id) % AVATAR_COLORS.length];
  return (
    <span className={`avatar-wrap ${className}`}>
      <span className="avatar" style={{ background: color }}>
        {src ? (
          <img className="avatar-img" src={src} alt="" />
        ) : (
          name.trim().charAt(0).toUpperCase() || "?"
        )}
      </span>
      {online && <span className="presence-dot" />}
    </span>
  );
}

function MessageStatus({ status }: { status: LocalMessage["status"] }) {
  switch (status) {
    case "read":
      return <span className="tick tick-read" title="Seen"><CheckCheck size={16} /></span>;
    case "delivered":
      return <span className="tick" title="Delivered"><CheckCheck size={16} /></span>;
    case "sent":
      return <span className="tick" title="Sent"><Check size={16} /></span>;
    case "sending":
      return <span className="tick" title="Sending"><Clock size={13} /></span>;
    case "queued":
      return <span className="tick" title="Queued for delivery"><Clock size={13} /></span>;
    case "offline":
      return <span className="tick tick-error" title="Not delivered"><AlertCircle size={14} /></span>;
    default:
      return null;
  }
}

const SWIPE_TRIGGER = 56;
const SWIPE_MAX = 72;

/**
 * WhatsApp-style "slide to reply": drag a message to the right and release
 * past the threshold. Vertical scrolling is left to the browser (touch-action: pan-y).
 * Mouse users get a small hover reply button instead of drag, so text stays selectable.
 */
function SwipeReply({
  id, className, enabled, onReply, children
}: {
  id: string;
  className: string;
  enabled: boolean;
  onReply: () => void;
  children: React.ReactNode;
}) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const axisRef = useRef<"h" | "v" | null>(null);
  const armedRef = useRef(false);

  const reset = () => {
    startRef.current = null;
    axisRef.current = null;
    armedRef.current = false;
    setDragging(false);
    setOffset(0);
  };

  const handleDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!enabled || event.pointerType === "mouse") return;
    startRef.current = { x: event.clientX, y: event.clientY };
    axisRef.current = null;
    armedRef.current = false;
  };

  const handleMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = startRef.current;
    if (!start) return;

    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;

    if (!axisRef.current) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;

      if (dx > 0 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        axisRef.current = "h";
        setDragging(true);
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      } else {
        axisRef.current = "v";
        startRef.current = null;
        return;
      }
    }

    const pulled = dx <= 0 ? 0 : Math.min(SWIPE_MAX, dx * 0.8);
    const armed = pulled >= SWIPE_TRIGGER;
    if (armed && !armedRef.current && typeof navigator.vibrate === "function") {
      navigator.vibrate(12);
    }
    armedRef.current = armed;
    setOffset(pulled);
  };

  const handleUp = () => {
    const shouldReply = axisRef.current === "h" && armedRef.current;
    reset();
    if (shouldReply) onReply();
  };

  const progress = Math.min(1, offset / SWIPE_TRIGGER);

  return (
    <div
      id={id}
      className={`${className} ${dragging ? "swiping" : ""}`}
      onPointerDown={handleDown}
      onPointerMove={handleMove}
      onPointerUp={handleUp}
      onPointerCancel={reset}
    >
      <span
        className={`swipe-reply-icon ${offset >= SWIPE_TRIGGER ? "armed" : ""}`}
        style={{
          opacity: progress,
          transform: `translateY(-50%) scale(${0.6 + progress * 0.4})`
        }}
        aria-hidden="true"
      >
        <Reply size={18} />
      </span>

      <div
        className="swipe-content"
        style={offset > 0 ? { transform: `translateX(${offset}px)` } : undefined}
      >
        {children}
        {enabled && (
          <button
            type="button"
            className="hover-reply-btn"
            onClick={onReply}
            aria-label="Reply"
            title="Reply"
          >
            <Reply size={16} />
          </button>
        )}
      </div>
    </div>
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
  const [callNotice, setCallNotice] = useState<CallNotice | null>(null);
  const [callSeconds, setCallSeconds] = useState(0);
  const [showMessageSearch, setShowMessageSearch] = useState(false);
  const [chatFilter, setChatFilter] = useState<"all" | "unread">("all");
  const [menuOpensUp, setMenuOpensUp] = useState(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectedAtRef = useRef<number | null>(null);
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [canSwitchCamera, setCanSwitchCamera] = useState(false);
  const switchingCameraRef = useRef(false);

  // Browser-supported audio output devices. Some browsers expose an earpiece/
  // receiver as an output; Android Chrome commonly does not expose it.
  const [audioOutputDevices, setAudioOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedAudioOutput, setSelectedAudioOutput] = useState("default");
  const [audioOutputSelectionSupported, setAudioOutputSelectionSupported] = useState(false);

  // Only offer the flip button when the device really has more than one camera.
  useEffect(() => {
    if (!localStream || activeCall?.mode !== "video") {
      setCanSwitchCamera(false);
      return;
    }
    let cancelled = false;
    navigator.mediaDevices
      ?.enumerateDevices()
      .then(devices => {
        if (!cancelled) {
          setCanSwitchCamera(devices.filter(device => device.kind === "videoinput").length > 1);
        }
      })
      .catch(() => { if (!cancelled) setCanSwitchCamera(false); });
    return () => { cancelled = true; };
  }, [localStream, activeCall?.mode]);

  const notify = (kind: CallNoticeKind, text: string) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setCallNotice({ kind, text });
    noticeTimerRef.current = setTimeout(() => setCallNotice(null), 5500);
  };

  const dismissNotice = () => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = null;
    setCallNotice(null);
  };

  const currentCallDuration = () =>
    connectedAtRef.current
      ? Math.max(0, Math.floor((Date.now() - connectedAtRef.current) / 1000))
      : 0;

  useEffect(() => () => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
  }, []);

  // Live call timer.
  useEffect(() => {
    if (activeCall?.phase !== "connected") return;
    const tick = () => setCallSeconds(currentCallDuration());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [activeCall?.phase, activeCall?.callId]);

  // Close the message menu with the Escape key.
  useEffect(() => {
    if (!openMessageMenuId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMessageMenuId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openMessageMenuId]);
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
    setShowMessageSearch(false);
    setOpenMessageMenuId(null);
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
  }, [remoteStream, activeCall?.mode, activeCall?.callId]);

  // Discover outputs after call permissions are granted. If the browser exposes
  // a handset receiver, prefer it automatically for voice calls.
  useEffect(() => {
    let cancelled = false;

    const discoverAudioOutputs = async () => {
      try {
        if (!navigator.mediaDevices?.enumerateDevices) return;
        const devices = await navigator.mediaDevices.enumerateDevices();
        const outputs = devices.filter(device => device.kind === "audiooutput");
        if (cancelled) return;

        setAudioOutputDevices(outputs);
        const supportsSinkSelection = outputs.length > 0 &&
          typeof (HTMLMediaElement.prototype as HTMLMediaElement & {
            setSinkId?: (deviceId: string) => Promise<void>;
          }).setSinkId === "function";
        setAudioOutputSelectionSupported(supportsSinkSelection);

        if (activeCall?.mode === "audio" && selectedAudioOutput === "default") {
          const receiver = outputs.find(device =>
            /earpiece|receiver|handset|phone speaker/i.test(device.label)
          );
          if (receiver) setSelectedAudioOutput(receiver.deviceId);
        }
      } catch (outputError) {
        console.warn("Unable to discover audio output devices:", outputError);
      }
    };

    if (activeCall) void discoverAudioOutputs();

    navigator.mediaDevices?.addEventListener?.("devicechange", discoverAudioOutputs);
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener?.("devicechange", discoverAudioOutputs);
    };
  }, [activeCall?.callId, activeCall?.mode, localStream]);

  // Apply the chosen output to the active remote media element when supported.
  useEffect(() => {
    const mediaElement = activeCall?.mode === "video"
      ? remoteVideoRef.current
      : remoteAudioRef.current;
    if (!mediaElement) return;

    const outputElement = mediaElement as HTMLMediaElement & {
      setSinkId?: (deviceId: string) => Promise<void>;
    };
    if (typeof outputElement.setSinkId !== "function") return;

    void outputElement.setSinkId(selectedAudioOutput).catch(outputError => {
      console.warn("Unable to apply selected audio output:", outputError);
    });
  }, [selectedAudioOutput, remoteStream, activeCall?.mode, activeCall?.callId]);

  useEffect(() => {
    if (localVideoRef.current) localVideoRef.current.srcObject = localStream;
  }, [localStream]);

  const sendCallSignal = (payload: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      notify("error", "Connection lost. Reconnect before starting a call.");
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
    setFacingMode("user");
  };

  const clearCall = () => {
    if (callTimeoutRef.current) {
      clearTimeout(callTimeoutRef.current);
      callTimeoutRef.current = null;
    }
    releaseCallMedia();
    connectedAtRef.current = null;
    setCallSeconds(0);
    setSelectedAudioOutput("default");
    setAudioOutputDevices([]);
    setAudioOutputSelectionSupported(false);
    activeCallRef.current = null;
    setActiveCall(null);
  };

  const finishCall = (notifyPeer = true) => {
    const call = activeCallRef.current;
    const seconds = currentCallDuration();
    if (notifyPeer && call) {
      sendCallSignal({
        type: call.phase === "incoming" ? "call_reject" : "call_end",
        call_id: call.callId
      });
    }
    clearCall();
    if (call && call.phase !== "incoming") {
      notify("ended", describeCall(call, seconds));
    }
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
        if (!connectedAtRef.current) connectedAtRef.current = Date.now();
        setActiveCall(previous => previous ? { ...previous, phase: "connected" } : previous);
      } else if (pc.connectionState === "failed") {
        notify("error", "Call connection failed. Your network may require a TURN relay.");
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
    dismissNotice();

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
            notify("noanswer", `${contact.full_name} didn't pick up. Try again later.`);
          }
        }, 30_000);
      }
    } catch (mediaError) {
      console.error("Call media permission error:", mediaError);
      notify("error", "Allow microphone" + (mode === "video" ? " and camera" : "") + " access to make a call. Use HTTPS and check browser permissions.");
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
      notify("error", "Allow microphone" + (call.mode === "video" ? " and camera" : "") + " access to answer.");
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

  // Swap between front and back camera without dropping the call.
  const switchCamera = async () => {
    const stream = localStreamRef.current;
    const call = activeCallRef.current;
    if (!stream || !call || call.mode !== "video" || switchingCameraRef.current) return;

    const oldTrack = stream.getVideoTracks()[0];
    if (!oldTrack) return;

    switchingCameraRef.current = true;
    const nextFacing = facingMode === "user" ? "environment" : "user";
    const oldDeviceId = oldTrack.getSettings().deviceId;
    const sender = peerConnectionRef.current
      ?.getSenders()
      .find(item => item.track?.kind === "video");

    const applyTrack = async (track: MediaStreamTrack, facing: "user" | "environment") => {
      track.enabled = cameraEnabled;
      if (sender) await sender.replaceTrack(track);
      stream.removeTrack(oldTrack);
      stream.addTrack(track);
      const refreshed = new MediaStream(stream.getTracks());
      localStreamRef.current = refreshed;
      setLocalStream(refreshed);
      setFacingMode(facing);
    };

    // Many phones cannot open both cameras at once, so release the current one first.
    oldTrack.stop();

    try {
      let newTrack: MediaStreamTrack;
      try {
        const next = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { exact: nextFacing } },
          audio: false
        });
        newTrack = next.getVideoTracks()[0];
      } catch {
        // Devices without facingMode support (for example laptops): cycle by device id.
        const devices = (await navigator.mediaDevices.enumerateDevices())
          .filter(device => device.kind === "videoinput");
        const other = devices.find(device => device.deviceId && device.deviceId !== oldDeviceId);
        if (!other) throw new Error("No other camera available");
        const next = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: other.deviceId } },
          audio: false
        });
        newTrack = next.getVideoTracks()[0];
      }
      await applyTrack(newTrack, nextFacing);
    } catch (switchError) {
      console.error("Camera switch error:", switchError);
      notify("error", "Unable to switch the camera on this device.");
      // The old camera was released, so bring it back to keep the call video alive.
      try {
        const restored = await navigator.mediaDevices.getUserMedia({
          video: { facingMode },
          audio: false
        });
        await applyTrack(restored.getVideoTracks()[0], facingMode);
      } catch (restoreError) {
        console.error("Unable to restore camera:", restoreError);
      }
    } finally {
      switchingCameraRef.current = false;
    }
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
          notify("error", "Call disconnected because the server connection was lost.");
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
              dismissNotice();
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
                  notify("error", "Unable to establish the call.");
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
                  notify("error", "Unable to answer the call connection.");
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
                  notify("error", "Unable to complete the call connection.");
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
            const failedCall = activeCallRef.current;
            if (failedCall?.callId === data.call_id) {
              clearCall();
              if (data.type === "call_rejected") {
                notify("declined", `${failedCall.peerName} declined your call.`);
              } else if (data.type === "call_busy") {
                notify("busy", `${failedCall.peerName} is on another call.`);
              } else {
                notify("unavailable", `${failedCall.peerName} is offline or unavailable.`);
              }
            }
          }

          if (data.type === "call_ended") {
            const endedCall = activeCallRef.current;
            if (endedCall?.callId === data.call_id) {
              const seconds = currentCallDuration();
              clearCall();
              if (endedCall.phase === "incoming") {
                notify("missed", `${endedCall.mode === "video" ? "Video" : "Voice"} call from ${endedCall.peerName}`);
              } else {
                notify("ended", describeCall(endedCall, seconds));
              }
            }
          }

          if (data.type === "call_error") {
            if (!data.call_id || activeCallRef.current?.callId === data.call_id) {
              notify("error", data.detail || "Unable to process the call request.");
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
  const visibleChats = chatFilter === "unread"
    ? recentChats.filter(chat => chat.unreadCount > 0)
    : recentChats;
  const totalUnread = recentChats.reduce((sum, chat) => sum + chat.unreadCount, 0);
  const selectedOnline = selected ? onlineUsers.has(selected.user_id) : false;

  const callBlockedReason = !selected
    ? ""
    : !connected
      ? "Reconnecting to the server..."
      : !selectedOnline
        ? `${selected.full_name} is offline`
        : !hasExistingChat
          ? "Send a message first to enable calls"
          : activeCall
            ? "You are already on a call"
            : "";

  const closeConversation = () => {
    selectedRef.current = null;
    setSelected(null);
    setMessageSearch("");
    setShowMessageSearch(false);
    setOpenMessageMenuId(null);
    setReplyingTo(null);
  };

  const openMessageMenu = (
    event: React.MouseEvent<HTMLButtonElement>,
    messageId: string
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setMenuOpensUp(window.innerHeight - rect.bottom < 340);
    setOpenMessageMenuId(current => (current === messageId ? null : messageId));
  };

  const startReply = (message: LocalMessage) => {
    setReplyingTo(message);
    setOpenMessageMenuId(null);
    requestAnimationFrame(() => {
      document.querySelector<HTMLInputElement>(".message-composer input")?.focus();
    });
  };

  const callIsVideo = activeCall?.mode === "video";
  const callRinging = activeCall?.phase === "incoming" || activeCall?.phase === "outgoing";
  const showRemoteVideo = Boolean(callIsVideo && remoteStream && activeCall?.phase === "connected");
  const callStatusText = !activeCall
    ? ""
    : activeCall.phase === "incoming"
      ? `Incoming ${activeCall.mode} call...`
      : activeCall.phase === "outgoing"
        ? "Calling..."
        : activeCall.phase === "connecting"
          ? "Connecting..."
          : formatCallDuration(callSeconds);

  const NoticeIcon = callNotice ? NOTICE_META[callNotice.kind].Icon : null;

  return (
    <main className="chat-app">
      {/* ================= SIDEBAR ================= */}
      <aside className={`chat-sidebar ${selected ? "sidebar-hidden" : ""}`}>
        <header className="chat-sidebar-header">
          <div className="chat-brand">
            <span className="chat-brand-icon">
              <MessageCircle size={20} />
            </span>
            <span className="chat-brand-name">Connect<span>X</span></span>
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
            aria-label="Logout"
          >
            <LogOut size={20} />
          </button>
        </header>

        <div className="current-user">
          <Avatar name={user.full_name} id={user.id} className="avatar-md" />

          <div className="current-user-info">
            <strong>{user.full_name}</strong>
            <span>@{user.username}</span>
          </div>

          <span className={`connection-status ${connected ? "is-connected" : ""}`}>
            <span className="connection-indicator" />
            {connected ? "Online" : "Connecting"}
          </span>
        </div>

        <div className="chat-search">
          <Search size={18} />
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Search people by name or username"
            aria-label="Search people"
          />
          {searching && <RefreshCw className="search-spinner" size={16} />}
          {query && !searching && (
            <button
              type="button"
              className="search-clear"
              onClick={() => setQuery("")}
              aria-label="Clear search"
            >
              <X size={16} />
            </button>
          )}
        </div>

        {!query.trim() && (
          <div className="chat-filters">
            <button
              type="button"
              className={`filter-chip ${chatFilter === "all" ? "filter-chip-active" : ""}`}
              onClick={() => setChatFilter("all")}
            >
              All
            </button>
            <button
              type="button"
              className={`filter-chip ${chatFilter === "unread" ? "filter-chip-active" : ""}`}
              onClick={() => setChatFilter("unread")}
            >
              Unread{totalUnread > 0 ? ` ${totalUnread}` : ""}
            </button>
          </div>
        )}

        <div className="contact-list">
          {!query.trim() ? (
            <>
              {visibleChats.map(chat => {
                const last = chat.lastMessage;
                const mineLast = last.from_user_id === user.id;

                return (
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
                      <Avatar
                        name={chat.contact.full_name}
                        id={chat.contact.user_id}
                        src={chat.contact.profile_picture_url}
                        online={onlineUsers.has(chat.contact.user_id)}
                        className="avatar-lg"
                      />
                      <div className="contact-info recent-contact-info">
                        <div className="recent-contact-top">
                          <strong>{chat.contact.full_name}</strong>
                          <time className={chat.unreadCount > 0 ? "has-unread" : ""}>
                            {formatChatTime(last.sent_at)}
                          </time>
                        </div>
                        <div className="recent-contact-bottom">
                          <span className="recent-preview">
                            {mineLast && !last.is_deleted && <MessageStatus status={last.status} />}
                            <span className={last.is_deleted ? "preview-deleted" : ""}>
                              {last.is_deleted ? "This message was deleted" : last.text}
                            </span>
                          </span>
                          {chat.unreadCount > 0 && (
                            <span className="unread-count">
                              {chat.unreadCount > 99 ? "99+" : chat.unreadCount}
                            </span>
                          )}
                        </div>
                      </div>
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
                );
              })}

              {visibleChats.length === 0 && (
                <div className="empty-contacts">
                  <MessageCircle size={28} />
                  <p>{chatFilter === "unread" ? "No unread chats." : "Your recent conversations will appear here."}</p>
                  {chatFilter === "all" && <span>Search for someone to start chatting.</span>}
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
                    selected?.user_id === contact.user_id ? "contact-active" : ""
                  }`}
                  onClick={() => openConversation(contact)}
                >
                  <Avatar
                    name={contact.full_name}
                    id={contact.user_id}
                    src={contact.profile_picture_url}
                    online={onlineUsers.has(contact.user_id)}
                    className="avatar-lg"
                  />

                  <div className="contact-info">
                    <strong>{contact.full_name}</strong>
                    <span>@{contact.username}</span>
                  </div>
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

      {/* ================= CHAT ================= */}
      <section className={`chat-main ${selected ? "chat-main-visible" : ""}`}>
        {selected ? (
          <>
            <header className="conversation-header">
              <button
                className="chat-icon-button mobile-back"
                onClick={closeConversation}
                aria-label="Back to recent chats"
              >
                <ArrowLeft size={22} />
              </button>

              <Avatar
                name={selected.full_name}
                id={selected.user_id}
                src={selected.profile_picture_url}
                className="avatar-md"
              />

              <div className="conversation-user">
                <strong>{selected.full_name}</strong>
                <span className={typing ? "status-typing" : ""}>
                  {typing ? "typing..." : selectedOnline ? "online" : "offline"}
                </span>
              </div>

              <div className="conversation-call-actions">
                <button
                  type="button"
                  className="call-action-button"
                  title={callBlockedReason || "Video call"}
                  aria-label="Start video call"
                  disabled={Boolean(callBlockedReason)}
                  onClick={() => void startCall("video")}
                >
                  <Video size={21} />
                </button>
                <button
                  type="button"
                  className="call-action-button"
                  title={callBlockedReason || "Voice call"}
                  aria-label="Start voice call"
                  disabled={Boolean(callBlockedReason)}
                  onClick={() => void startCall("audio")}
                >
                  <Phone size={19} />
                </button>
                <button
                  type="button"
                  className={`call-action-button ${showMessageSearch ? "action-on" : ""}`}
                  title="Search messages"
                  aria-label="Search messages"
                  onClick={() => {
                    if (showMessageSearch) {
                      setMessageSearch("");
                      setActiveSearchIndex(0);
                    }
                    setShowMessageSearch(value => !value);
                  }}
                >
                  <Search size={20} />
                </button>
              </div>
            </header>

            {error && <div className="chat-error">{error}</div>}

            {showMessageSearch && (
              <div className="message-tools">
                <Search size={16} />

                <input
                  value={messageSearch}
                  onChange={event => setMessageSearch(event.target.value)}
                  placeholder="Search in this chat"
                  aria-label="Search messages in this conversation"
                  autoFocus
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
                    <X size={16} />
                  </button>
                )}

                <div className="search-navigation">
                  <span className="search-result-count">
                    {messageSearch.trim()
                      ? visibleMessages.length > 0
                        ? `${safeSearchIndex + 1}/${visibleMessages.length}`
                        : "No results"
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
                        <ChevronUp size={18} />
                      </button>

                      <button
                        type="button"
                        onClick={() => goToSearchMatch("down")}
                        disabled={visibleMessages.length === 0}
                        title="Next match"
                        aria-label="Next matching message"
                      >
                        <ChevronDown size={18} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            {pinnedMessages.length > 0 && (
              <div className="pinned-messages-panel">
                <div className="pinned-panel-title">
                  <Pin size={14} /> Pinned messages
                </div>

                <div className="pinned-message-list">
                  {pinnedMessages.map(item => (
                    <button
                      key={item.message_id}
                      type="button"
                      onClick={() =>
                        document.getElementById(`message-${item.message_id}`)
                          ?.scrollIntoView({ behavior: "smooth", block: "center" })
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
                <Avatar
                  name={selected.full_name}
                  id={selected.user_id}
                  src={selected.profile_picture_url}
                  className="avatar-xl"
                />
                <h2>{selected.full_name}</h2>
                {selected.username && <p>@{selected.username}</p>}
              </div>

              {visibleMessages.map((message, index) => {
                const mine = message.from_user_id === user.id;
                const previous = visibleMessages[index - 1];
                const showDay =
                  !previous ||
                  new Date(previous.sent_at).toDateString() !==
                    new Date(message.sent_at).toDateString();
                const startsGroup =
                  showDay || previous.from_user_id !== message.from_user_id;
                const isActiveSearchMatch =
                  messageSearch.trim() && index === safeSearchIndex;
                const quoted = message.reply_to_message_id
                  ? messages.find(item => item.message_id === message.reply_to_message_id)
                  : undefined;

                return (
                  <Fragment key={message.message_id}>
                    {showDay && (
                      <div className="date-chip">
                        <span>{formatDayLabel(message.sent_at)}</span>
                      </div>
                    )}

                    <SwipeReply
                      id={`message-${message.message_id}`}
                      className={`message-row ${mine ? "message-mine" : ""} ${
                        isActiveSearchMatch ? "active-search-message" : ""
                      } ${startsGroup ? "group-start" : ""}`}
                      enabled={!message.is_deleted && editingMessageId !== message.message_id}
                      onReply={() => startReply(message)}
                    >
                      <div
                        className={`message-bubble ${startsGroup ? "has-tail" : ""} ${
                          message.is_deleted ? "message-deleted" : ""
                        }`}
                      >
                        {message.reply_to_message_id && !message.is_deleted && (
                          <button
                            type="button"
                            className="reply-quote"
                            onClick={() =>
                              document
                                .getElementById(`message-${message.reply_to_message_id}`)
                                ?.scrollIntoView({ behavior: "smooth", block: "center" })
                            }
                          >
                            <span className="reply-quote-name">
                              {quoted
                                ? quoted.from_user_id === user.id
                                  ? "You"
                                  : selected.full_name
                                : "Original message"}
                            </span>
                            <p>{message.reply_to_text}</p>
                          </button>
                        )}

                        {editingMessageId === message.message_id ? (
                          <form className="message-edit-form" onSubmit={saveEditedMessage}>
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
                              : highlightSearchText(message.text, messageSearch)}
                          </p>
                        )}

                        {message.reactions &&
                          Object.entries(message.reactions).some(([, ids]) => ids.length > 0) && (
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
                                    onClick={() => void toggleReaction(message, emoji)}
                                    title={`${ids.length} reaction${ids.length === 1 ? "" : "s"}`}
                                  >
                                    {emoji} {ids.length}
                                  </button>
                                ))}
                            </div>
                          )}

                        <div className="message-meta">
                          {message.edited_at && !message.is_deleted && (
                            <span className="edited-label">Edited</span>
                          )}

                          <time>
                            {new Date(message.sent_at).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit"
                            })}
                          </time>

                          {mine && !message.is_deleted && <MessageStatus status={message.status} />}

                          {!message.is_deleted && editingMessageId !== message.message_id && (
                            <div className="message-menu-wrap">
                              <button
                                type="button"
                                className="message-menu-trigger"
                                aria-label="Message options"
                                aria-haspopup="menu"
                                aria-expanded={openMessageMenuId === message.message_id}
                                title="Message options"
                                onClick={event => openMessageMenu(event, message.message_id)}
                              >
                                <ChevronDown size={18} />
                              </button>

                              {openMessageMenuId === message.message_id && (
                                <div
                                  className={`message-options-menu ${menuOpensUp ? "menu-up" : ""}`}
                                  role="menu"
                                >
                                  <div className="menu-sheet-handle" />

                                  <div className="message-menu-reactions" aria-label="Quick reactions">
                                    {["❤️", "😂", "👍", "😮", "😢", "🔥"].map(emoji => (
                                      <button
                                        type="button"
                                        key={emoji}
                                        title={`React ${emoji}`}
                                        onClick={() => {
                                          void toggleReaction(message, emoji);
                                          setOpenMessageMenuId(null);
                                        }}
                                      >
                                        {emoji}
                                      </button>
                                    ))}
                                  </div>

                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      void togglePin(message);
                                      setOpenMessageMenuId(null);
                                    }}
                                  >
                                    <Pin size={17} /> {message.pinned ? "Unpin message" : "Pin message"}
                                  </button>
                                  {mine && (
                                    <>
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          startEditingMessage(message);
                                          setOpenMessageMenuId(null);
                                        }}
                                      >
                                        <Pencil size={17} /> Edit message
                                      </button>
                                      <button
                                        type="button"
                                        role="menuitem"
                                        className="message-menu-delete"
                                        onClick={() => {
                                          setOpenMessageMenuId(null);
                                          void deleteMessage(message);
                                        }}
                                      >
                                        <Trash2 size={17} /> Delete message
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </SwipeReply>
                  </Fragment>
                );
              })}

              {messageSearch && visibleMessages.length === 0 && (
                <div className="empty-message-search">No messages match your search.</div>
              )}

              <div ref={bottomRef} />
            </div>

            {openMessageMenuId && (
              <div
                className="message-menu-backdrop"
                onClick={() => setOpenMessageMenuId(null)}
              />
            )}

            <form className="message-composer" onSubmit={sendMessage}>
              {replyingTo && (
                <div className="reply-composer-preview">
                  <div>
                    <strong>
                      {replyingTo.from_user_id === user.id ? "You" : selected.full_name}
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

              <div className="composer-row">
                <input
                  value={messageText}
                  onChange={event => handleTextChange(event.target.value)}
                  onBlur={() => {
                    if (typingRef.current) clearTimeout(typingRef.current);
                    sendTyping(false);
                  }}
                  placeholder={connected ? "Type a message" : "Reconnecting..."}
                  maxLength={4000}
                  disabled={!connected}
                  autoComplete="off"
                  enterKeyHint="send"
                />

                <button
                  type="submit"
                  className="composer-send"
                  disabled={!connected || !messageText.trim()}
                  aria-label="Send message"
                >
                  <Send size={20} />
                </button>
              </div>
            </form>
          </>
        ) : (
          <div className="chat-placeholder">
            <div className="placeholder-icon">
              <MessageCircle size={40} />
            </div>
            <h1>ConnectX</h1>
            <p>
              Send messages and make voice or video calls. Pick a chat from
              the list or search for someone to start a new conversation.
            </p>
          </div>
        )}
      </section>

      {/* ================= CALL RESULT TOAST ================= */}
      {callNotice && NoticeIcon && (
        <div
          className={`call-toast call-toast-${callNotice.kind}`}
          role="status"
          aria-live="polite"
        >
          <span className="call-toast-icon">
            <NoticeIcon size={20} />
          </span>
          <span className="call-toast-body">
            <strong>{NOTICE_META[callNotice.kind].title}</strong>
            <span>{callNotice.text}</span>
          </span>
          <button
            type="button"
            className="call-toast-close"
            onClick={dismissNotice}
            aria-label="Dismiss call message"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* ================= CALL SCREEN ================= */}
      {activeCall && (
        <div
          className={`call-screen call-${activeCall.mode} call-phase-${activeCall.phase} ${
            showRemoteVideo ? "has-remote" : ""
          }`}
          role="dialog"
          aria-modal="true"
          aria-label="Call controls"
        >
          {callIsVideo ? (
            <video ref={remoteVideoRef} autoPlay playsInline className="call-remote-video" />
          ) : (
            <audio ref={remoteAudioRef} autoPlay />
          )}

          <div className="call-backdrop" />

          <header className="call-topbar">
            <span className="call-mode-pill">
              {callIsVideo ? <Video size={14} /> : <Phone size={14} />}
              ConnectX {callIsVideo ? "video" : "voice"} call
            </span>
          </header>

          <div className="call-identity">
            <div className={`call-avatar-wrap ${callRinging ? "is-ringing" : ""}`}>
              <Avatar
                name={activeCall.peerName}
                id={activeCall.peerId}
                className="call-avatar"
              />
            </div>
            <h2>{activeCall.peerName}</h2>
            <p className={`call-status ${activeCall.phase === "connected" ? "call-timer" : ""}`}>
              {callStatusText}
            </p>
          </div>

          {callIsVideo && localStream && (
            <video
              ref={localVideoRef}
              autoPlay
              muted
              playsInline
              className={`call-local-video ${!cameraEnabled ? "cam-off" : ""} ${
                facingMode === "environment" ? "cam-back" : ""
              }`}
            />
          )}

          {activeCall.phase === "connected" &&
            audioOutputSelectionSupported && audioOutputDevices.length > 1 && (
              <div className="call-audio-output" style={{
                position: "absolute",
                left: "50%",
                bottom: "112px",
                transform: "translateX(-50%)",
                zIndex: 5,
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "8px 12px",
                borderRadius: "12px",
                background: "rgba(0, 0, 0, 0.38)",
                color: "#fff",
                maxWidth: "calc(100% - 32px)"
              }}>
                <label htmlFor="connectx-call-audio-output" style={{ fontSize: "13px", whiteSpace: "nowrap" }}>
                  Audio output
                </label>
                <select
                  id="connectx-call-audio-output"
                  value={selectedAudioOutput}
                  onChange={event => setSelectedAudioOutput(event.target.value)}
                  style={{
                    maxWidth: "190px",
                    minWidth: "110px",
                    padding: "7px 9px",
                    border: "1px solid rgba(255,255,255,.35)",
                    borderRadius: "8px",
                    background: "#fff",
                    color: "#17202a"
                  }}
                >
                  <option value="default">Default device</option>
                  {audioOutputDevices
                    .filter(device => device.deviceId && device.deviceId !== "default")
                    .map(device => (
                      <option key={device.deviceId} value={device.deviceId}>
                        {device.label || "Audio output"}
                      </option>
                    ))}
                </select>
              </div>
            )}

          <div className="call-actions">
            {activeCall.phase === "incoming" ? (
              <>
                <button type="button" className="call-btn call-btn-danger" onClick={() => finishCall(true)}>
                  <span className="call-btn-circle"><PhoneOff size={26} /></span>
                  <span className="call-btn-label">Decline</span>
                </button>
                <button type="button" className="call-btn call-btn-accept" onClick={() => void acceptCall()}>
                  <span className="call-btn-circle">
                    {callIsVideo ? <Video size={26} /> : <Phone size={26} />}
                  </span>
                  <span className="call-btn-label">Accept</span>
                </button>
              </>
            ) : activeCall.phase === "outgoing" ? (
              <>
                {callIsVideo && canSwitchCamera && (
                  <button type="button" className="call-btn" onClick={() => void switchCamera()}>
                    <span className="call-btn-circle"><SwitchCamera size={24} /></span>
                    <span className="call-btn-label">Flip</span>
                  </button>
                )}

                <button type="button" className="call-btn call-btn-danger" onClick={() => finishCall(true)}>
                  <span className="call-btn-circle"><PhoneOff size={26} /></span>
                  <span className="call-btn-label">Cancel</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={`call-btn ${microphoneMuted ? "call-btn-active" : ""}`}
                  onClick={toggleMicrophone}
                >
                  <span className="call-btn-circle">
                    {microphoneMuted ? <MicOff size={24} /> : <Mic size={24} />}
                  </span>
                  <span className="call-btn-label">{microphoneMuted ? "Unmute" : "Mute"}</span>
                </button>

                {callIsVideo && (
                  <button
                    type="button"
                    className={`call-btn ${!cameraEnabled ? "call-btn-active" : ""}`}
                    onClick={toggleCamera}
                  >
                    <span className="call-btn-circle">
                      {cameraEnabled ? <Video size={24} /> : <VideoOff size={24} />}
                    </span>
                    <span className="call-btn-label">{cameraEnabled ? "Camera" : "Camera off"}</span>
                  </button>
                )}

                {callIsVideo && canSwitchCamera && (
                  <button type="button" className="call-btn" onClick={() => void switchCamera()}>
                    <span className="call-btn-circle"><SwitchCamera size={24} /></span>
                    <span className="call-btn-label">Flip</span>
                  </button>
                )}

                <button type="button" className="call-btn call-btn-danger" onClick={() => finishCall(true)}>
                  <span className="call-btn-circle"><PhoneOff size={26} /></span>
                  <span className="call-btn-label">End</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </main>
  );
}

export default ChatDashboard;
