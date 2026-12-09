
import { useState, type FormEvent } from "react";
import axios from "axios";
import {
  BookOpen,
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

const API_BASE_URL =
  import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";

type User = {
  id: number;
  full_name: string;
  username: string;
};

function App() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState<"error" | "success">("error");
  const [user, setUser] = useState<User | null>(null);

  const changeMode = (nextMode: "login" | "register") => {
    setMode(nextMode);
    setMessage("");
    setPassword("");
    setConfirmPassword("");
    setShowPassword(false);
    setShowConfirmPassword(false);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage("");

    if (mode === "register") {
      if (fullName.trim().length < 2) {
        setMessage("Please enter your full name.");
        return;
      }

      if (username.trim().length < 3) {
        setMessage("Username must contain at least 3 characters.");
        return;
      }

      if (password.length < 8) {
        setMessage("Password must contain at least 8 characters.");
        return;
      }

      if (password !== confirmPassword) {
        setMessage("Passwords do not match.");
        return;
      }
    }

    if (!username.trim() || !password) {
      setMessage("Please enter your username and password.");
      return;
    }

    setLoading(true);

    try {
      if (mode === "register") {
        await axios.post(`${API_BASE_URL}/api/auth/register`, {
          full_name: fullName.trim(),
          username: username.trim(),
          password,
        });

        setMessageType("success");
        setMessage("Registration completed successfully. Please sign in.");
        setPassword("");
        setConfirmPassword("");
        setMode("login");
      } else {
        const loginResponse = await axios.post(
          `${API_BASE_URL}/api/auth/login`,
          {
            username: username.trim(),
            password,
          }
        );

        const token = loginResponse.data.access_token;

        localStorage.setItem("connectx_token", token);

        const profileResponse = await axios.get(
          `${API_BASE_URL}/api/auth/me`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          }
        );

        setUser(profileResponse.data);
      }
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const detail = error.response?.data?.detail;

        setMessage(
          typeof detail === "string"
            ? detail
            : "Unable to complete your request. Please try again."
        );
      } else {
        setMessage("Something went wrong. Please try again.");
      }

      setMessageType("error");
    } finally {
      setLoading(false);
    }
  };

  const logout = () => {
    localStorage.removeItem("connectx_token");
    setUser(null);
    setUsername("");
    setPassword("");
    setConfirmPassword("");
    setFullName("");
    setMessage("");
    setMode("login");
  };

  if (user) {
    return <ChatDashboard user={user} onLogout={logout} />;
  }

  return (
    <div className="auth-page">
      <header className="portal-header">
        <div className="portal-top-strip">
          TAMIL NADU PUBLIC SERVICE COMMISSION EXAM PREPARATION
        </div>

        <div className="portal-header-inner">
          <div className="portal-brand">
            <div className="portal-logo">
              <BookOpen size={27} strokeWidth={2} />
            </div>

            <div className="portal-brand-text">
              <h1>TNPSC EXAM PORTAL</h1>
              <p>Examination Preparation and Learning Portal</p>
            </div>
          </div>

          <div className="portal-header-right">
            <ShieldCheck size={17} />
            <span>Secure Student Login</span>
          </div>
        </div>
      </header>

      <main className="auth-main">
        <div className="portal-breadcrumb">
          <span>Home</span>
          <span className="breadcrumb-divider">/</span>
          <strong>
            {mode === "login" ? "Candidate Login" : "Candidate Registration"}
          </strong>
        </div>

        <section className="portal-content">
          <div className="portal-intro">
            <h2>Welcome to TNPSC Exam Portal</h2>
            <p>
              Your preparation journey for Tamil Nadu government examinations
              starts here.
            </p>
          </div>

          <div className="auth-card">
            <div className="card-heading">
              <div className="heading-icon">
                <BookOpen size={21} />
              </div>

              <div>
                <h2>
                  {mode === "login"
                    ? "Candidate Login"
                    : "New Candidate Registration"}
                </h2>
                <p>
                  {mode === "login"
                    ? "Login using your registered account credentials."
                    : "Enter your details to create a candidate account."}
                </p>
              </div>
            </div>

            <div className="mode-switch" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "login"}
                className={mode === "login" ? "active" : ""}
                onClick={() => changeMode("login")}
              >
                Candidate Login
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mode === "register"}
                className={mode === "register" ? "active" : ""}
                onClick={() => changeMode("register")}
              >
                New Registration
              </button>
            </div>

            <form onSubmit={handleSubmit} className="auth-form">
              {mode === "register" && (
                <div className="field-group">
                  <label htmlFor="fullName">Candidate Full Name</label>
                  <div className="input-wrap">
                    <UserRound size={18} />
                    <input
                      id="fullName"
                      type="text"
                      placeholder="Enter your full name"
                      value={fullName}
                      onChange={(event) => setFullName(event.target.value)}
                      autoComplete="name"
                      required
                    />
                  </div>
                </div>
              )}

              <div className="field-group">
                <label htmlFor="username">Username</label>
                <div className="input-wrap">
                  <AtSign size={18} />
                  <input
                    id="username"
                    type="text"
                    placeholder="Enter your registered username"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    autoComplete="username"
                    required
                  />
                </div>
              </div>

              <div className="field-group">
                <label htmlFor="password">Password</label>
                <div className="input-wrap">
                  <LockKeyhole size={18} />
                  <input
                    id="password"
                    type={showPassword ? "text" : "password"}
                    placeholder="Enter your password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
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
                  <span className="field-hint">
                    Password must contain at least 8 characters.
                  </span>
                )}
              </div>

              {mode === "register" && (
                <div className="field-group">
                  <label htmlFor="confirmPassword">Confirm Password</label>
                  <div className="input-wrap">
                    <LockKeyhole size={18} />
                    <input
                      id="confirmPassword"
                      type={showConfirmPassword ? "text" : "password"}
                      placeholder="Re-enter your password"
                      value={confirmPassword}
                      onChange={(event) =>
                        setConfirmPassword(event.target.value)
                      }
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

              {message && (
                <div className={`message-box ${messageType}`} role="alert">
                  {message}
                </div>
              )}

              <button
                type="submit"
                className="submit-button"
                disabled={loading}
              >
                <span>
                  {loading
                    ? "Please wait..."
                    : mode === "login"
                      ? "Login to Portal"
                      : "Create Candidate Account"}
                </span>

                {!loading && <ArrowRight size={18} />}
              </button>
            </form>

            <div className="switch-text">
              {mode === "login" ? (
                <>
                  New candidate?{" "}
                  <button type="button" onClick={() => changeMode("register")}>
                    Register here
                  </button>
                </>
              ) : (
                <>
                  Already registered?{" "}
                  <button type="button" onClick={() => changeMode("login")}>
                    Login here
                  </button>
                </>
              )}
            </div>

            <div className="form-security">
              <ShieldCheck size={16} />
              <span>Your account information is handled securely.</span>
            </div>
          </div>

          <div className="portal-notice">
            <strong>Important Notice</strong>
            <p>
              This is an independent examination preparation portal and is
              not an official Tamil Nadu Public Service Commission website.
            </p>
          </div>
        </section>
      </main>

      <footer className="portal-footer">
        <p>© {new Date().getFullYear()} TNPSC Exam Portal</p>
        <span>Examination Preparation and Learning Portal</span>
      </footer>
    </div>
  );
}

export default App;
