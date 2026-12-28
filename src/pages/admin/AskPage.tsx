// /admin/ask — the owner's general chat. "How did the setters perform last
// week?" and follow-ups, across the whole business, read-only.
//
// AUDIENCE: admin + super_admin ONLY (owner decision 2026-12-28). The route
// sits behind AdminOnlyProtectedRoute, but that guard also admits `employee`
// (it is folded into isAdmin), so this page checks the role itself as well.
// The edge function and RLS are the real gate; this is the honest front door.
//
// LAYOUT: saved conversations on the left, the open one on the right, the
// composer pinned to the bottom. On a phone-width screen the list becomes a
// panel that slides over the conversation.
//
// WHEN THE BACKEND IS NOT THERE (it is not deployed as of this build): the
// conversation list shows "could not be loaded" with the real error and a
// Retry — never "No conversations yet" — and a question shows "could not be
// reached" with the HTTP status and the server's words.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import {
  ArrowDownIcon,
  ArrowPathIcon,
  Bars3Icon,
  ChatBubbleLeftRightIcon,
  CheckIcon,
  PaperAirplaneIcon,
  PencilSquareIcon,
  PlusIcon,
  StopIcon,
  TrashIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { useUserProfile } from "@/context/UserProfileContext";
import { loading, type Readable } from "@/lib/readable";
import { useAsk } from "@/hooks/useAsk";
import {
  deleteConversation,
  listConversations,
  renameConversation,
  type AskConversation,
} from "@/services/askService";
import AskMessageView from "@/components/admin/ask/AskMessageView";
import LoadingPage from "@/pages/LoadingPage";

const STARTERS = [
  "How did the setters perform last week?",
  "How many submissions do we have open, and what does product fit say for each?",
  "Which deals are waiting on documents?",
  "What did funders say this week?",
];

function whenLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  if (days < 1) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (days < 7) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

const iconBtn =
  "grid h-7 w-7 shrink-0 place-items-center rounded-md text-gray-400 hover:bg-gray-200 hover:text-gray-700 dark:hover:bg-gray-600 dark:hover:text-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue";

export default function AskPage() {
  const { profile, isLoading: profileLoading } = useUserProfile();
  const allowed = profile?.role === "admin" || profile?.role === "super_admin";
  if (profileLoading) return <LoadingPage />;
  if (!allowed) return <Navigate to="/admin" replace />;
  return <AskWorkspace />;
}

function AskWorkspace() {
  const navigate = useNavigate();
  const { conversationId: routeId } = useParams<{ conversationId?: string }>();
  const conversationId = routeId ?? null;

  // ── Saved conversations ────────────────────────────────────────────────────
  const [conversations, setConversations] = useState<Readable<AskConversation[]>>(loading());
  const refreshConversations = useCallback(async (quiet = false) => {
    if (!quiet) setConversations(loading());
    setConversations(await listConversations());
  }, []);
  useEffect(() => {
    void refreshConversations();
  }, [refreshConversations]);

  const onConversation = useCallback(
    (id: string | null, wasNew: boolean) => {
      void refreshConversations(true);
      if (id && wasNew) navigate(`/admin/ask/${id}`, { replace: true });
    },
    [navigate, refreshConversations],
  );

  const { thread, status, streaming, send, stop, reset, reload, dropLastTurn } = useAsk(
    conversationId,
    onConversation,
  );

  // ── List actions: rename, delete (inline two-step — never a browser popup) ─
  const [listOpen, setListOpen] = useState(false); // phone-width slide-over
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [armedDelete, setArmedDelete] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const newChat = () => {
    reset();
    setListOpen(false);
    setArmedDelete(null);
    setRenaming(null);
    navigate("/admin/ask");
    composerRef.current?.focus();
  };

  const openConversation = (id: string) => {
    setListOpen(false);
    setArmedDelete(null);
    navigate(`/admin/ask/${id}`);
  };

  const saveRename = async () => {
    if (!renaming) return;
    const title = renaming.title.trim();
    const { id } = renaming;
    if (!title) {
      setRenaming(null);
      return;
    }
    setBusyId(id);
    setListError(null);
    try {
      await renameConversation(id, title);
      setConversations((c) =>
        c.kind === "ok" ? { kind: "ok", value: c.value.map((x) => (x.id === id ? { ...x, title } : x)) } : c,
      );
      setRenaming(null);
    } catch (e) {
      setListError(e instanceof Error ? e.message : "The rename did not save.");
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async (id: string) => {
    setBusyId(id);
    setListError(null);
    try {
      await deleteConversation(id);
      setConversations((c) =>
        c.kind === "ok" ? { kind: "ok", value: c.value.filter((x) => x.id !== id) } : c,
      );
      setArmedDelete(null);
      if (conversationId === id) {
        reset();
        navigate("/admin/ask", { replace: true });
      }
    } catch (e) {
      setListError(e instanceof Error ? e.message : "The conversation was not deleted.");
    } finally {
      setBusyId(null);
    }
  };

  // ── Composer ───────────────────────────────────────────────────────────────
  const [draft, setDraft] = useState("");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft]);

  // ── Scroll: follow the answer, unless the reader has scrolled up ───────────
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = atBottom;
    setAway(!atBottom);
  };
  const jumpToLatest = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stick.current = true;
    setAway(false);
    el.scrollTop = el.scrollHeight;
  }, []);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [thread, status]);
  // Opening a different conversation always starts at its latest message.
  useEffect(() => {
    stick.current = true;
    setAway(false);
  }, [conversationId]);

  const messages = thread.kind === "ok" ? thread.value : [];
  const missing = thread.kind === "ok" && messages.length === 0 && conversationId !== null;
  const canAsk = thread.kind === "ok" && !missing;
  const lastMessage = messages[messages.length - 1];
  const lastFailed =
    !!lastMessage && lastMessage.role === "assistant" && !lastMessage.streaming && (!!lastMessage.error || !!lastMessage.stopped);

  const ask = (text: string) => {
    if (!text.trim() || streaming || !canAsk) return;
    setDraft("");
    jumpToLatest();
    void send(text);
  };

  const retryLast = () => {
    const question = messages[messages.length - 2];
    if (!lastFailed || !question || question.role !== "user") return;
    dropLastTurn();
    jumpToLatest();
    // Let the dropped pair leave state before the same question is re-added.
    window.setTimeout(() => void send(question.content), 0);
  };

  const activeTitle =
    conversationId && conversations.kind === "ok"
      ? conversations.value.find((c) => c.id === conversationId)?.title
      : null;

  return (
    <div className="relative flex h-full min-h-0 bg-gray-50 dark:bg-gray-900">
      {/* Phone-width backdrop behind the slide-over list */}
      {listOpen && (
        <button
          type="button"
          aria-label="Close conversation list"
          onClick={() => setListOpen(false)}
          className="absolute inset-0 z-10 bg-black/40 md:hidden"
        />
      )}

      {/* ── Conversation list ─────────────────────────────────────────────── */}
      <aside
        aria-label="Saved conversations"
        className={`${
          listOpen ? "flex" : "hidden"
        } absolute inset-y-0 left-0 z-20 w-[min(20rem,85%)] flex-col border-r border-gray-200 bg-white shadow-xl dark:border-gray-700 dark:bg-gray-800 md:static md:z-auto md:flex md:w-72 md:shrink-0 md:shadow-none`}
      >
        <div className="flex items-center gap-2 border-b border-gray-200 p-3 dark:border-gray-700">
          <button
            type="button"
            onClick={newChat}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-ocean-blue px-3 py-2 text-sm font-semibold text-white hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800"
          >
            <PlusIcon className="h-4 w-4" aria-hidden />
            New chat
          </button>
          <button type="button" onClick={() => setListOpen(false)} aria-label="Close conversation list" className={`${iconBtn} md:hidden`}>
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        {listError && (
          <div role="alert" className="m-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-700 dark:bg-red-900/20 dark:text-red-200">
            <div className="flex items-start gap-2">
              <span className="min-w-0 flex-1 break-words">{listError}</span>
              <button type="button" onClick={() => setListError(null)} aria-label="Dismiss" className="shrink-0 font-semibold">
                ✕
              </button>
            </div>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {conversations.kind === "loading" && (
            <p className="px-2 py-3 text-xs text-gray-500 dark:text-gray-400">Loading saved conversations…</p>
          )}

          {conversations.kind === "unreadable" && (
            <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-100">
              <p className="font-semibold">Saved conversations could not be loaded.</p>
              <p className="mt-1">This is not the same as having none.</p>
              <p className="mt-2 break-words font-mono text-[11px]">{conversations.why}</p>
              <button
                type="button"
                onClick={() => void refreshConversations()}
                className="mt-2 inline-flex items-center gap-1 rounded-md border border-current px-2 py-1 font-semibold hover:bg-black/5 dark:hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue"
              >
                <ArrowPathIcon className="h-3.5 w-3.5" aria-hidden />
                Try again
              </button>
            </div>
          )}

          {conversations.kind === "ok" && conversations.value.length === 0 && (
            <p className="px-2 py-3 text-xs text-gray-500 dark:text-gray-400">
              No saved conversations yet. Ask something and it is kept here.
            </p>
          )}

          {conversations.kind === "ok" && conversations.value.length > 0 && (
            <ul className="space-y-0.5">
              {conversations.value.map((c) => {
                const active = c.id === conversationId;
                const isRenaming = renaming?.id === c.id;
                const isArmed = armedDelete === c.id;
                const busy = busyId === c.id;
                return (
                  <li
                    key={c.id}
                    className={`group rounded-lg ${
                      active ? "bg-mint-green/10" : "hover:bg-gray-100 dark:hover:bg-gray-700/60"
                    }`}
                  >
                    {isRenaming ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void saveRename();
                        }}
                        className="flex items-center gap-1 p-1.5"
                      >
                        <input
                          autoFocus
                          aria-label="Conversation title"
                          value={renaming.title}
                          maxLength={120}
                          disabled={busy}
                          onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") setRenaming(null);
                          }}
                          className="min-w-0 flex-1 rounded-md border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900 focus:border-ocean-blue focus:outline-none focus:ring-1 focus:ring-ocean-blue dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
                        />
                        <button type="submit" disabled={busy} aria-label="Save title" className={iconBtn}>
                          <CheckIcon className="h-4 w-4" />
                        </button>
                        <button type="button" onClick={() => setRenaming(null)} aria-label="Cancel rename" className={iconBtn}>
                          <XMarkIcon className="h-4 w-4" />
                        </button>
                      </form>
                    ) : isArmed ? (
                      <div className="flex items-center gap-2 p-2 text-xs">
                        <span className="min-w-0 flex-1 truncate font-semibold text-red-700 dark:text-red-300">
                          Delete "{c.title?.trim() || "Untitled conversation"}"?
                        </span>
                        <button
                          type="button"
                          autoFocus
                          disabled={busy}
                          onClick={() => void confirmDelete(c.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") setArmedDelete(null);
                          }}
                          className="rounded-md bg-red-600 px-2 py-1 font-semibold text-white hover:bg-red-700 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                        >
                          {busy ? "Deleting…" : "Delete forever"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setArmedDelete(null)}
                          className="rounded-md border border-gray-300 px-2 py-1 font-semibold text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue"
                        >
                          Keep
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-0.5 pr-1">
                        <button
                          type="button"
                          onClick={() => openConversation(c.id)}
                          aria-current={active ? "page" : undefined}
                          className="min-w-0 flex-1 rounded-lg px-2.5 py-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue"
                        >
                          <span
                            className={`block truncate text-sm ${
                              active ? "font-semibold text-emerald-700 dark:text-mint-green" : "text-gray-800 dark:text-gray-100"
                            }`}
                          >
                            {c.title?.trim() || "Untitled conversation"}
                          </span>
                          <span className="block text-[11px] text-gray-400 dark:text-gray-500">{whenLabel(c.updated_at)}</span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Rename ${c.title?.trim() || "conversation"}`}
                          title="Rename"
                          onClick={() => {
                            setArmedDelete(null);
                            setRenaming({ id: c.id, title: c.title ?? "" });
                          }}
                          className={`${iconBtn} md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 md:focus:opacity-100`}
                        >
                          <PencilSquareIcon className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${c.title?.trim() || "conversation"}`}
                          title="Delete (asks you to confirm)"
                          onClick={() => {
                            setRenaming(null);
                            setArmedDelete(c.id);
                          }}
                          className={`${iconBtn} hover:!text-red-600 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 md:focus:opacity-100`}
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>

      {/* ── Conversation ──────────────────────────────────────────────────── */}
      <section className="flex min-w-0 flex-1 flex-col" aria-label="Conversation">
        <header className="flex items-center gap-2 border-b border-gray-200 bg-white px-3 py-2.5 dark:border-gray-700 dark:bg-gray-800 sm:px-5">
          <button
            type="button"
            onClick={() => setListOpen(true)}
            aria-label="Show saved conversations"
            className={`${iconBtn} md:hidden`}
          >
            <Bars3Icon className="h-5 w-5" />
          </button>
          <ChatBubbleLeftRightIcon className="h-5 w-5 shrink-0 text-ocean-blue" aria-hidden />
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold text-gray-900 dark:text-white">
            {activeTitle?.trim() || (conversationId ? "Conversation" : "Ask")}
          </h1>
          <span
            className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-600 dark:bg-gray-700 dark:text-gray-300"
            title="Ask only reads. It cannot send, move, or change anything."
          >
            Read-only
          </span>
          <button
            type="button"
            onClick={newChat}
            aria-label="New chat"
            title="New chat"
            className={`${iconBtn} md:hidden`}
          >
            <PlusIcon className="h-5 w-5" />
          </button>
        </header>

        <div className="relative min-h-0 flex-1">
          <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-y-auto">
            <div className="mx-auto w-full max-w-4xl space-y-4 px-3 py-5 sm:px-5">
              {thread.kind === "loading" && (
                <p className="py-10 text-center text-sm text-gray-500 dark:text-gray-400">Loading conversation…</p>
              )}

              {thread.kind === "unreadable" && (
                <div role="alert" className="mx-auto max-w-xl rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-100">
                  <p className="font-semibold">This conversation could not be loaded.</p>
                  <p className="mt-1 text-xs">Its messages were not read — that is not the same as it being empty.</p>
                  <p className="mt-2 break-words font-mono text-xs">{thread.why}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={reload} className="inline-flex items-center gap-1 rounded-md border border-current px-2.5 py-1 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue">
                      <ArrowPathIcon className="h-3.5 w-3.5" aria-hidden />
                      Try again
                    </button>
                    <button type="button" onClick={newChat} className="rounded-md border border-current px-2.5 py-1 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue">
                      Start a new chat
                    </button>
                  </div>
                </div>
              )}

              {missing && (
                <div className="mx-auto max-w-xl rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200">
                  <p className="font-semibold">No messages were found for this conversation.</p>
                  <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    It may have been deleted, or it is not one of yours — only your own conversations are readable.
                  </p>
                  <button type="button" onClick={newChat} className="mt-3 rounded-md bg-ocean-blue px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800">
                    Start a new chat
                  </button>
                </div>
              )}

              {thread.kind === "ok" && messages.length === 0 && !conversationId && (
                <div className="mx-auto max-w-2xl py-8 text-center sm:py-14">
                  <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-ocean-blue text-white">
                    <ChatBubbleLeftRightIcon className="h-6 w-6" aria-hidden />
                  </span>
                  <h2 className="mt-4 text-xl font-bold text-gray-900 dark:text-white">Ask about the business</h2>
                  <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                    Setters, submissions, product fit, documents, funders. Answers show their sources and how they were worked out.
                  </p>
                  <div className="mt-6 flex flex-wrap justify-center gap-2">
                    {STARTERS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => ask(q)}
                        className="rounded-full border border-ocean-blue/40 bg-white px-3.5 py-2 text-left text-sm font-medium text-ocean-blue hover:bg-ocean-blue hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue dark:bg-gray-800 dark:text-sky-300 dark:hover:bg-ocean-blue dark:hover:text-white transition"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((m, i) => {
                const isLast = i === messages.length - 1;
                return (
                  <AskMessageView
                    key={m.id}
                    message={m}
                    status={isLast ? status : null}
                    onRetry={isLast && lastFailed ? retryLast : undefined}
                  />
                );
              })}
            </div>
          </div>

          {away && messages.length > 0 && (
            <button
              type="button"
              onClick={jumpToLatest}
              className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 shadow-lg hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700"
            >
              <ArrowDownIcon className="h-3.5 w-3.5" aria-hidden />
              {streaming ? "Still answering — jump to latest" : "Jump to latest"}
            </button>
          )}
        </div>

        {/* ── Composer ───────────────────────────────────────────────────── */}
        <div className="border-t border-gray-200 bg-white px-3 py-3 dark:border-gray-700 dark:bg-gray-800 sm:px-5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              ask(draft);
            }}
            className="mx-auto flex w-full max-w-4xl items-end gap-2"
          >
            <label htmlFor="ask-composer" className="sr-only">
              Your question
            </label>
            <textarea
              id="ask-composer"
              ref={composerRef}
              rows={1}
              value={draft}
              disabled={!canAsk}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  ask(draft);
                }
              }}
              placeholder={
                !canAsk
                  ? "Start a new chat to ask a question"
                  : streaming
                    ? "Answering… you can type your next question"
                    : "Ask a question — Enter to send, Shift+Enter for a new line"
              }
              className="max-h-[200px] min-h-[42px] flex-1 resize-none rounded-xl border border-gray-300 bg-white px-3.5 py-2.5 text-sm text-gray-900 placeholder:text-gray-400 focus:border-ocean-blue focus:outline-none focus:ring-1 focus:ring-ocean-blue disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
            />
            {streaming ? (
              <button
                type="button"
                onClick={stop}
                className="inline-flex h-[42px] shrink-0 items-center gap-1.5 rounded-xl bg-red-600 px-3.5 text-sm font-semibold text-white hover:bg-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800"
              >
                <StopIcon className="h-4 w-4" aria-hidden />
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!canAsk || !draft.trim()}
                className="inline-flex h-[42px] shrink-0 items-center gap-1.5 rounded-xl bg-ocean-blue px-3.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ocean-blue focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800"
              >
                <PaperAirplaneIcon className="h-4 w-4" aria-hidden />
                <span className="hidden sm:inline">Send</span>
                <span className="sr-only sm:hidden">Send</span>
              </button>
            )}
          </form>
        </div>
      </section>
    </div>
  );
}
