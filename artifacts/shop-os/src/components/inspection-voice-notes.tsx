import { useEffect, useRef, useState } from "react";
import { Mic, MicOff } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Browser dictation only; no audio file is recorded or attached. */
export function InspectionVoiceNotes({ onTranscript }: { onTranscript: (text: string) => void }) {
  const [active, setActive] = useState(false);
  const [error, setError] = useState("");
  const recognition = useRef<any>(null);
  const callback = useRef(onTranscript);
  callback.current = onTranscript;
  const Speech = typeof window === "undefined" ? null
    : (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  useEffect(() => () => {
    if (recognition.current) {
      recognition.current.onresult = null;
      recognition.current.onend = null;
      recognition.current.onerror = null;
      recognition.current.abort();
    }
  }, []);

  function toggle() {
    if (active) { recognition.current?.stop(); return; }
    setError("");
    try {
      const rec = new Speech();
      recognition.current = rec;
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = navigator.language || "en-US";
      rec.onresult = (event: any) => {
        const words: string[] = [];
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) words.push(event.results[i][0].transcript);
        }
        if (words.length) callback.current(words.join(" ").trim());
      };
      rec.onend = () => setActive(false);
      rec.onerror = (event: any) => {
        setActive(false);
        if (event.error === "aborted") return;
        setError(event.error === "not-allowed" || event.error === "service-not-allowed"
          ? "Microphone access was blocked. Allow microphone access in browser settings, or type your notes."
          : event.error === "no-speech" ? "No speech detected. Try again or type your notes."
          : event.error === "audio-capture" ? "No microphone is available. Type your notes instead."
          : "Dictation is unavailable. Check your connection or type your notes.");
      };
      rec.start();
      setActive(true);
    } catch {
      setActive(false);
      setError("Could not start dictation. Check microphone permissions or type your notes.");
    }
  }
  return (
    <div className="space-y-1">
      <Button type="button" variant={active ? "default" : "outline"} size="sm"
        disabled={!Speech} onClick={toggle} aria-pressed={active}>
        {active ? <MicOff className="h-3.5 w-3.5 mr-1" /> : <Mic className="h-3.5 w-3.5 mr-1" />}
        {active ? "Stop dictation" : "Dictate notes"}
      </Button>
      <p className="text-xs text-muted-foreground" role="status">
        {!Speech ? "Voice typing is not supported here. Use your keyboard’s microphone or type notes."
          : active ? "Listening… speak, then tap Stop dictation."
          : "Converts speech to written notes; does not attach audio."}
      </p>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </div>
  );
}
