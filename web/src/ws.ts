export type EngineState = "stopped" | "loading" | "running" | "stopping" | "error";

export type Status = {
  state: EngineState;
  error: string;
  notice?: string;
  device: string;
  compute_device?: string;
  model: string;
  model_loaded: boolean;
  level: number;
  proc_ms: number;
};

export type OverlayStyle = {
  style: "pop" | "karaoke" | "pill" | "typewriter";
  accent: string;
  speed: "fast" | "normal" | "smooth";
  size: number;
  font: string;
  weight: string;
  color: string;
  bgcolor: string;
  bg: number;
  stroke: number;
  lines: number;
  hold: number;
  width: number;
  margin: number;
  pos: "bottom" | "top";
  align: "left" | "center" | "right";
  partial: boolean;
  upper: boolean;
};

export type FinalEvent = {
  type: "final";
  id: number;
  text: string;
  start?: number;
  end?: number;
  proc_ms?: number;
  test?: boolean;
};

export type PartialEvent = {
  type: "partial";
  stable: string;
  unstable: string;
  proc_ms?: number;
};

export type CaptionEvent =
  | FinalEvent
  | PartialEvent
  | { type: "clear" }
  | { type: "style"; overlay: Partial<OverlayStyle> }
  | ({ type: "status" } & Status)
  | { type: "hello"; status: Status; overlay?: Partial<OverlayStyle>; recent: FinalEvent[] };

/** WebSocket that reconnects forever with backoff (the server may restart while OBS is open). */
export function connect(
  onEvent: (e: CaptionEvent) => void,
  onState?: (connected: boolean) => void,
  base?: string,
): void {
  let delay = 500;
  const url = base ?? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;

  const open = () => {
    const ws = new WebSocket(url);
    ws.onopen = () => {
      delay = 500;
      onState?.(true);
    };
    ws.onmessage = (m) => {
      try {
        onEvent(JSON.parse(m.data as string) as CaptionEvent);
      } catch {
        /* ignore malformed */
      }
    };
    ws.onclose = () => {
      onState?.(false);
      setTimeout(open, delay);
      delay = Math.min(delay * 2, 5000);
    };
    ws.onerror = () => ws.close();
  };
  open();
}
