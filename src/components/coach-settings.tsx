"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, ChevronDown, Copy, RefreshCw, Terminal, X } from "lucide-react";
import { request } from "@/lib/client-api";
import type { ProviderStatus } from "@/lib/coach-auth";
import styles from "./coach-settings.module.css";
import s from "./training.module.css";

const usage = "https://chatgpt.com/settings/usage";
export function providerName(provider: string) {
  return provider === "library" ? "Library only" : provider === "key" ? "OpenAI API" : "ChatGPT plan";
}

function VpsSetup({ mode }: { mode: "first" | "new" | number }) {
  const [copied, setCopied] = useState<"yes" | "manual" | null>(null);
  const flag = typeof mode === "number" ? ` --account ${mode}` : mode === "new" ? " --new" : "";
  const command = `pnpm coach:connect user@your-vps${flag}`;

  useEffect(() => {
    if (copied !== "yes") return;
    const timer = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied("yes");
    } catch {
      setCopied("manual");
    }
  }

  return (
    <div className={styles.setup}>
      <strong>
        <Terminal size={15} />
        {typeof mode === "number" ? "Reconnect from your Mac" : "One-time VPS setup"}
      </strong>
      <small>
        After deployment, open Terminal in the bjj-notes project on your Mac. Replace{" "}
        <code>user@your-vps</code> with your SSH alias or a user@host with Docker access.
      </small>
      <div className={styles.command}>
        <code>{command}</code>
        <button
          type="button"
          className="icon-button"
          onClick={copy}
          aria-label="Copy example command"
          title="Copy example command"
        >
          {copied === "yes" ? <Check size={15} /> : <Copy size={15} />}
        </button>
      </div>
      <span role="status" className={copied === "manual" ? styles.manual : "sr-only"}>
        {copied === "manual" && "Select the command to copy it manually."}
        {copied === "yes" && "Example copied"}
      </span>
      <small>
        The command opens ChatGPT in your default browser. Sign in there. When Terminal confirms the
        connection, reload this site and choose <b>Use plan</b> in Coach settings if needed.
      </small>
      <button type="button" className="button button--secondary" onClick={() => window.location.reload()}>
        <RefreshCw size={14} /> Reload site
      </button>
    </div>
  );
}

export function CoachSettings({
  status,
  provider,
  choose,
}: {
  status: ProviderStatus;
  provider: string;
  choose: (p: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const connected = useSearchParams().get("connection");
  const [welcome, setWelcome] = useState(connected === "welcome");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [local, setLocal] = useState(false);
  const [setup, setSetup] = useState<string | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLocal(location.protocol === "http:" && ["localhost", "127.0.0.1"].includes(location.hostname));
    if (connected === "welcome" || connected === "failed") dialog.current?.showModal();
    if (connected) window.history.replaceState(null, "", "/train?tab=coach");
  }, [connected]);
  const [failed] = useState(connected === "failed");
  async function change(action: "select" | "connect" | "disconnect", id?: string) {
    setError("");
    setBusy(true);
    try {
      const result = await request<{ url?: string; revoked?: boolean }>("/api/coach/connect", {
        method: "POST",
        body: JSON.stringify({ action, id }),
      });
      if (result.url) {
        window.location.assign(result.url);
        return;
      }
      if (result.revoked === false)
        setError(
          "Signed out here. Remote revocation was not confirmed. Disconnect BJJ Notes in ChatGPT settings.",
        );
      if (action === "select" && id) choose(id);
      if (action === "disconnect" && provider === id) choose("library");
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const done = () => dialog.current?.close();
  return (
    <>
      <button
        type="button"
        className="button button--secondary"
        title="Coach settings"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        <span className={provider === "library" ? s.dot : s.on} />
        {provider === "library" ? "Coach settings" : providerName(provider)}
        <ChevronDown size={14} />
      </button>
      <dialog
        className={s.dialog}
        ref={dialog}
        onClose={() => {
          setWelcome(false);
          setSetup(null);
        }}
        aria-labelledby="coach-setting-title"
      >
        <div className={s.between}>
          <h2 id="coach-setting-title">{welcome ? "You’re using your ChatGPT plan" : "Coach settings"}</h2>
          <button className="icon-button" aria-label="Close settings" onClick={done}>
            <X size={16} />
          </button>
        </div>
        {welcome ? (
          <>
            <p>
              Eligible coaching requests here use your ChatGPT plan. You can manage usage in ChatGPT settings.
            </p>
            <div className={s.between}>
              <a className={s.link} target="_blank" rel="noreferrer" href={usage}>
                Manage usage
              </a>
              <button className="button button--primary" onClick={done}>
                Got it
              </button>
            </div>
          </>
        ) : (
          <div className={s.stack}>
            {failed && (
              <p role="alert">
                ChatGPT access wasn’t granted. Check eligibility and allow plan usage when signing in.
              </p>
            )}
            <small>
              AI lessons send your question, matching excerpts and any context you include to OpenAI.
              Journal analysis sends the note you select. Google login and Drive permissions stay separate.
            </small>
            <div className={s.topic}>
              <div className={s.between}>
                <strong>ChatGPT plan</strong>
                <a href={usage} target="_blank" rel="noreferrer" className={s.link}>
                  Manage usage ↗
                </a>
              </div>
              <small>When you use a connected plan, eligible requests count toward your ChatGPT usage.</small>
            </div>
            {status.accounts.map((account, index) => (
              <div className={s.row} key={account.id}>
                <strong>{account.name}</strong>
                <div className={s.actions}>
                  {account.connected &&
                    (provider === account.id ? (
                      <span className="badge badge--focus">In use</span>
                    ) : (
                      <button
                        className="button button--secondary"
                        disabled={busy}
                        onClick={() => account.active ? choose(account.id) : void change("select", account.id)}
                      >
                        Use plan
                      </button>
                    ))}
                  <button
                    className={account.connected ? "text-button" : "button button--secondary"}
                    disabled={busy}
                    aria-expanded={local ? undefined : setup === account.id}
                    onClick={() =>
                      local
                        ? void change("connect", account.id)
                        : setSetup(setup === account.id ? null : account.id)
                    }
                  >
                    {local ? (account.connected ? "Reconnect" : "Sign in again") : "Reconnect via SSH"}
                  </button>
                  {account.connected && (
                    <button
                      className="text-button"
                      disabled={busy}
                      onClick={() => void change("disconnect", account.id)}
                    >
                      Disconnect
                    </button>
                  )}
                </div>
                {!local && setup === account.id && <VpsSetup mode={index + 1} />}
              </div>
            ))}
            {local ? (
              <button
                data-oai-siwc-button=""
                disabled={busy}
                className="button button--primary"
                onClick={() => void change("connect")}
              >
                Continue with ChatGPT
              </button>
            ) : status.accounts.length === 0 ? (
              <VpsSetup mode="first" />
            ) : (
              <>
                <button
                  className="button button--secondary"
                  disabled={busy}
                  aria-expanded={setup === "new"}
                  onClick={() => setSetup(setup === "new" ? null : "new")}
                >
                  Add another ChatGPT account
                </button>
                {setup === "new" && <VpsSetup mode="new" />}
              </>
            )}
            <div className={s.row}>
              <strong>OpenAI API</strong>
              <small>
                {status.hasKey
                  ? "Requests use separate API billing."
                  : "Set OPENAI_API_KEY on the server to enable separately billed requests."}
              </small>
              {status.hasKey && (
                <button
                  disabled={busy}
                  className="button button--secondary"
                  onClick={() => {
                    choose("key");
                    done();
                  }}
                >
                  {provider === "key" ? "In use" : "Use API key"}
                </button>
              )}
            </div>
            <button
              disabled={busy}
              className="button button--secondary"
              onClick={() => {
                choose("library");
                done();
              }}
            >
              Use library search without AI
            </button>
            {error && (
              <p role="alert" className="composer-error">
                {error}
              </p>
            )}
          </div>
        )}
      </dialog>
    </>
  );
}
