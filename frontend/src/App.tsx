
import { useState } from "react";
import type { FormEvent } from "react";
import axios from "axios";
import {
  MessageCircle,
  LockKeyhole,
  UserRound,
  AtSign,
  Eye,
  EyeOff,
  ArrowRight,
  ShieldCheck,
} from "lucide-react";
import "./App.css";
import ChatDashboard from "./ChatDashboard";

const API = axios.create({
  baseURL: import.meta.env.VITE_API_URL || "http://127.0.0.1:8000",
});

type User = {
  id: number;
  full_name: string;
  username: string;
};

type Mode = "login" | "register";

function App() {
  const [mode, setMode] = useState<Mode>("login");
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [user, setUser] = useState<User | null>(null);

  const resetMessages = () => {
    setError("");
    setSuccess("");
  };

  const switchMode = (nextMode: Mode) => {
    setMode(nextMode);
    resetMessages();
    setPassword("");
    setConfirmPassword("");
    setShowPassword(false);
    setShowConfirmPassword(false);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    resetMessages();

    if (mode === "register") {
      if (fullName.trim().length < 2) {
        setError("Please enter your full name.");
        return;
      }

      if (username.trim().length < 3) {
        setError("Username must contain at least 3 characters.");
        return;
      }

      if (password.length < 8) {
        setError("Password must contain at least 8 characters.");
        return;
      }

      if (password !== confirmPassword) {
        setError("Passwords do not match.");
        return;
      }
    }

    setLoading(true);

    try {
      if (mode === "register") {
        await API.post("/api/auth/register", {
          full_name: fullName.trim(),
          username: username.trim(),
          password,
        });

        setSuccess("Your account has been created. Please sign in.");
        setMode("login");
        setFullName("");
        setPassword("");
        setConfirmPassword("");
      } else {
        const response = await API.post("/api/auth/login", {
          username: username.trim(),
          password,
        });

        const token: string = response.data.access_token;

        const meResponse = await API.get("/api/auth/me", {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        localStorage.setItem("connectx_token", token);
        setUser(meResponse.data);
        setPassword("");
      }
    } catch (err: unknown) {
      if (axios.isAxiosError(err)) {
        const detail = err.response?.data?.detail;

        if (typeof detail === "string") {
          setError(detail);
        } else if (Array.isArray(detail)) {
          setError(
            detail
              .map((item: { msg?: string }) => item.msg || "Invalid input")
              .join(", ")
          );
        } else {
          setError(
            "Unable to connect. Check that the ConnectX backend is running."
          );
        }
      } else {
        setError("Something went wrong. Please try again.");
      }
    } finally {
      setLoading(false);
    }
  };

  const logout = () => {
    localStorage.removeItem("connectx_token");
    setUser(null);
    setUsername("");
    setPassword("");
    resetMessages();
    setMode("login");
  };

  if (user) {
    return <ChatDashboard user={user} onLogout={logout} />;
  }

  return (
    <main className="auth-page">
      <header className="portal-header">
        <div className="portal-brand">
          <div className="portal-logo">
            <MessageCircle size={25} strokeWidth={2.2} />
          </div>

          <div className="portal-brand-text">
            <h1>
              Connect<span>X</span>
            </h1>
            <p>Personal Communication Portal</p>
          </div>
        </div>

        <div className="portal-header-status">
          <ShieldCheck size={17} />
          <span>Secure access</span>
        </div>
      </header>

      <section className="auth-main">
        <div className="portal-intro">
          <p className="portal-overline">WELCOME TO CONNECTX</p>
          <h2>Your conversations, all in one place.</h2>
          <p>
            Sign in to continue chatting or create an account to get started
            with ConnectX.
          </p>
        </div>

        <section className="auth-card">
          <div className="card-heading">
            <div className="card-heading-icon">
              <LockKeyhole size={22} />
            </div>

            <div>
              <h2>
                {mode === "login" ? "Account Sign In" : "New Account Registration"}
              </h2>
              <p>
                {mode === "login"
                  ? "Enter your registered details below."
                  : "Complete the details below to create your account."}
              </p>
            </div>
          </div>

          <div className="mode-switch" role="tablist" aria-label="Account options">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              className={mode === "login" ? "mode-active" : ""}
              onClick={() => switchMode("login")}
            >
              Sign in
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              className={mode === "register" ? "mode-active" : ""}
              onClick={() => switchMode("register")}
            >
              Register
            </button>
          </div>

          {error && (
            <div className="message-box error-box" role="alert">
              {error}
            </div>
          )}

          {success && (
            <div className="message-box success-box" role="status">
              {success}
            </div>
          )}

          <form onSubmit={handleSubmit}>
            {mode === "register" && (
              <div className="field-group">
                <label htmlFor="fullName">Full Name</label>

                <div className="input-wrap">
                  <UserRound size={18} aria-hidden="true" />

                  <input
                    id="fullName"
                    type="text"
                    placeholder="Enter your full name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    maxLength={100}
                    autoComplete="name"
                    required
                  />
                </div>
              </div>
            )}

            <div className="field-group">
              <label htmlFor="username">Username</label>

              <div className="input-wrap">
                <AtSign size={18} aria-hidden="true" />

                <input
                  id="username"
                  type="text"
                  placeholder="Enter your username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  maxLength={32}
                  autoComplete="username"
                  required
                />
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="password">Password</label>

              <div className="input-wrap">
                <LockKeyhole size={18} aria-hidden="true" />

                <input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  placeholder="Enter your password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete={
                    mode === "login" ? "current-password" : "new-password"
                  }
                  required
                />

                <button
                  type="button"
                  className="visibility-button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>

              {mode === "register" && (
                <p className="field-hint">Password must contain at least 8 characters.</p>
              )}
            </div>

            {mode === "register" && (
              <div className="field-group">
                <label htmlFor="confirmPassword">Confirm Password</label>

                <div className="input-wrap">
                  <LockKeyhole size={18} aria-hidden="true" />

                  <input
                    id="confirmPassword"
                    type={showConfirmPassword ? "text" : "password"}
                    placeholder="Re-enter your password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    required
                  />

                  <button
                    type="button"
                    className="visibility-button"
                    onClick={() =>
                      setShowConfirmPassword(!showConfirmPassword)
                    }
                    aria-label={
                      showConfirmPassword ? "Hide password" : "Show password"
                    }
                  >
                    {showConfirmPassword ? (
                      <EyeOff size={18} />
                    ) : (
                      <Eye size={18} />
                    )}
                  </button>
                </div>
              </div>
            )}

            <button
              className="submit-button"
              type="submit"
              disabled={loading}
            >
              <span>
                {loading
                  ? "Please wait..."
                  : mode === "login"
                    ? "Sign in to ConnectX"
                    : "Create my account"}
              </span>

              {!loading && <ArrowRight size={18} />}
            </button>
          </form>

          <p className="switch-text">
            {mode === "login"
              ? "Don't have an account?"
              : "Already have an account?"}

            <button
              type="button"
              onClick={() =>
                switchMode(mode === "login" ? "register" : "login")
              }
            >
              {mode === "login" ? "Register here" : "Sign in here"}
            </button>
          </p>

          <div className="form-security">
            <ShieldCheck size={17} />
            <span>Secure authentication protects your account.</span>
          </div>
        </section>
      </section>

      <footer className="portal-footer">
        <span>ConnectX Personal Communication Portal</span>
        <span>Secure • Simple • Connected</span>
      </footer>
    </main>
  );
}

export default App;
