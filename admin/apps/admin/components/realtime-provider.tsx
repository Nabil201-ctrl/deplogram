"use client";

import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { io, type Socket } from "socket.io-client";

export type ProbeProgressData = {
  nodeId: string;
  nodeDbId?: string;
  nodeName?: string;
  step: string;
  cmd?: string;
  out?: string;
  code?: number;
  aiInput?: string;
  aiReason?: string;
  aiSource?: "groq" | "pattern";
  timestamp: string;
};

type RealtimeContextValue = {
  isConnected: boolean;
  probeProgress: ProbeProgressData[];
  error: string | null;
  connect: () => void;
  disconnect: () => void;
  clearProbeProgress: () => void;
};

export const RealtimeContext = createContext<RealtimeContextValue | null>(null);

/**
 * Persistent WebSocket provider. The probe/onboard live feed must survive
 * route changes: a user can open the onboard modal, step away to the node
 * detail page, then come back, and the stream must still be connected.
 *
 * Mounting useRealtime() per-component disconnected the socket on every
 * unmount, so navigating away from a running probe killed the feed and
 * restarting it on return made the page feel like it reset.
 *
 * Auth note: the gateway hard-disconnects sockets it cannot authenticate
 * (`client.disconnect(true)`). Socket.IO deliberately does NOT auto-reconnect
 * after a server-initiated disconnect, and this provider is mounted on the
 * login page too — so the pre-login socket was rejected once and stayed dead
 * for the rest of the session ("Invalid socket auth", empty live feed).
 * We therefore retry server-initiated disconnects with backoff until cookies
 * exist, and reuse the same socket instance on manual connect().
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const socketRef = useRef<Socket | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retries = useRef(0);
  const [isConnected, setIsConnected] = useState(false);
  const [probeProgress, setProbeProgress] = useState<ProbeProgressData[]>([]);
  const [error, setError] = useState<string | null>(null);

  const clearRetry = useCallback(() => {
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  }, []);

  const scheduleReconnect = useCallback(() => {
    if (retryTimer.current) return;
    // 2s, 4s, 8s … capped at 30s. Reset on a successful connect.
    const delay = Math.min(30_000, 2_000 * 2 ** Math.min(retries.current, 4));
    retries.current += 1;
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      const socket = socketRef.current;
      if (socket && !socket.connected) socket.connect();
    }, delay);
  }, []);

  const connect = useCallback(() => {
    // Reuse the existing socket: io() creates a brand-new connection each
    // call, which would leak sockets and race the live feed.
    if (socketRef.current) {
      if (!socketRef.current.connected) socketRef.current.connect();
      return;
    }

    // nc_access is httpOnly, so JavaScript often cannot read it. The socket
    // still authenticates: the browser sends the cookie to the API host.
    const token = document.cookie
      .split("; ")
      .find((c) => c.startsWith("nc_access="))
      ?.split("=")[1];

    const wsUrl = process.env.NEXT_PUBLIC_WS_URL || "";
    const socket = io(`${wsUrl}/ws`, {
      ...(token ? { auth: { token } } : {}),
      transports: ["websocket", "polling"],
      withCredentials: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 10_000,
    });

    socket.on("connect", () => {
      retries.current = 0;
      clearRetry();
      setIsConnected(true);
      setError(null);
    });

    socket.on("disconnect", (reason) => {
      setIsConnected(false);
      // `io server disconnect` means the gateway rejected us (usually because
      // login cookies did not exist yet). Socket.IO will not retry this case,
      // so drive the retry ourselves once the session exists.
      if (reason === "io server disconnect") scheduleReconnect();
    });

    socket.on("connect_error", (err) => {
      setError(err.message);
      setIsConnected(false);
    });

    socket.on("node.probe.progress", (data: ProbeProgressData) => {
      setProbeProgress((prev) => {
        const next = [...prev, data];
        return next.length > 300 ? next.slice(-300) : next;
      });
    });

    socket.on("error", (err: { message?: string } | string) => {
      setError(typeof err === "string" ? err : err?.message || "WebSocket error");
      // The gateway emits `error` then disconnects. Arm the reconnect here as
      // well so we do not depend on the disconnect reason arriving first.
      scheduleReconnect();
    });

    socketRef.current = socket;
  }, [clearRetry, scheduleReconnect]);

  const disconnect = useCallback(() => {
    clearRetry();
    retries.current = 0;
    socketRef.current?.disconnect();
    socketRef.current = null;
    setIsConnected(false);
  }, [clearRetry]);

  const clearProbeProgress = useCallback(() => {
    setProbeProgress([]);
  }, []);

  // Connect once on mount; the socket then lives for the lifetime of the
  // app shell, so probe feeds keep streaming across route changes.
  useEffect(() => {
    connect();
    return () => disconnect();
  }, [connect, disconnect]);

  const value = useMemo(
    () => ({ isConnected, probeProgress, error, connect, disconnect, clearProbeProgress }),
    [isConnected, probeProgress, error, connect, disconnect, clearProbeProgress],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}
