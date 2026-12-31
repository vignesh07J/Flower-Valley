import { useEffect, useRef, useState, type FormEvent } from 'react';

interface WelcomeOverlayProps {
  visible: boolean;
  onEnter: (name: string) => void;
}

const FLOATING_MOTES = [
  { left: '12%', top: '24%', size: 4, dur: '9s', delay: '0s' },
  { left: '24%', top: '68%', size: 3, dur: '11s', delay: '-2s' },
  { left: '38%', top: '18%', size: 5, dur: '12s', delay: '-4s' },
  { left: '66%', top: '28%', size: 4, dur: '10s', delay: '-1s' },
  { left: '78%', top: '72%', size: 5, dur: '13s', delay: '-5s' },
  { left: '84%', top: '34%', size: 3, dur: '8.5s', delay: '-3s' },
  { left: '18%', top: '82%', size: 3.5, dur: '10.5s', delay: '-6s' },
  { left: '54%', top: '79%', size: 4, dur: '9.5s', delay: '-2.5s' },
];

export function WelcomeOverlay({ visible, onEnter }: WelcomeOverlayProps) {
  const [name, setName] = useState('');
  const [exiting, setExiting] = useState(false);
  const [focused, setFocused] = useState(false);
  const [hint, setHint] = useState(false);
  const submitLockRef = useRef(false);
  const submitTimerRef = useRef<number | null>(null);

  // Reset exit transition state & submit lock cleanly whenever Replay returns to the welcome screen
  useEffect(() => {
    if (visible) {
      submitLockRef.current = false;
      setExiting(false);
      setHint(false);
    } else if (submitTimerRef.current !== null) {
      window.clearTimeout(submitTimerRef.current);
      submitTimerRef.current = null;
    }
  }, [visible]);

  useEffect(() => {
    return () => {
      if (submitTimerRef.current !== null) {
        window.clearTimeout(submitTimerRef.current);
      }
    };
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!visible || exiting || submitLockRef.current) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setHint(true);
      return;
    }
    submitLockRef.current = true;
    setExiting(true);
    submitTimerRef.current = window.setTimeout(() => {
      submitTimerRef.current = null;
      onEnter(trimmed);
    }, 650);
  };

  const isShown = visible && !exiting;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 30,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.5rem',
        background:
          'radial-gradient(circle at 50% 42%, rgba(12, 22, 46, 0.32) 0%, rgba(3, 6, 15, 0.68) 70%, rgba(2, 4, 10, 0.85) 100%)',
        backdropFilter: 'blur(3px)',
        opacity: isShown ? 1 : 0,
        pointerEvents: visible ? (exiting ? 'none' : 'auto') : 'none',
        transition: 'opacity 1.15s cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      {/* Subtle atmospheric ambient light halo */}
      <div
        className="animate-pulse-glow"
        style={{
          position: 'absolute',
          width: 'min(620px, 90vw)',
          height: 'min(620px, 90vw)',
          borderRadius: '50%',
          background:
            'radial-gradient(circle, rgba(145, 188, 255, 0.14) 0%, rgba(255, 224, 178, 0.06) 45%, transparent 72%)',
          pointerEvents: 'none',
        }}
      />

      {/* Soft floating particles */}
      <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
        {FLOATING_MOTES.map((m, idx) => (
          <span
            key={idx}
            className="animate-float-mote"
            style={
              {
                position: 'absolute',
                left: m.left,
                top: m.top,
                width: `${m.size}px`,
                height: `${m.size}px`,
                borderRadius: '50%',
                background: 'radial-gradient(circle, #fff8eb 0%, rgba(255, 232, 184, 0) 75%)',
                boxShadow: '0 0 12px rgba(255, 236, 198, 0.6)',
                '--mote-dur': m.dur,
                '--mote-delay': m.delay,
              } as React.CSSProperties
            }
          />
        ))}
      </div>

      {/* Centered Dreamy Card */}
      <form
        onSubmit={handleSubmit}
        style={{
          position: 'relative',
          width: 'min(480px, 92vw)',
          textAlign: 'center',
          padding: 'clamp(1.75rem, 4.5vw, 2.5rem) clamp(1.25rem, 4.5vw, 2.1rem)',
          borderRadius: '24px',
          background:
            'linear-gradient(155deg, rgba(18, 28, 52, 0.44) 0%, rgba(10, 15, 30, 0.56) 100%)',
          border: '1px solid rgba(255, 250, 240, 0.14)',
          boxShadow: '0 24px 70px rgba(0, 0, 0, 0.48)',
          transform: isShown ? 'translateY(0) scale(1)' : 'translateY(-14px) scale(0.98)',
          transition: 'transform 1.0s cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        <p
          className="font-ui"
          style={{
            fontSize: '0.72rem',
            letterSpacing: '0.28em',
            textTransform: 'uppercase',
            color: 'rgba(235, 224, 202, 0.72)',
            marginBottom: '0.9rem',
          }}
        >
          A World Made Just For You
        </p>

        <h1
          className="font-editorial"
          style={{
            fontSize: 'clamp(1.9rem, 4.5vw, 2.75rem)',
            lineHeight: 1.2,
            fontWeight: 400,
            color: '#fbf7ef',
            margin: '0 0 1.8rem',
            letterSpacing: '0.015em',
            textShadow: '0 2px 24px rgba(155, 195, 255, 0.25)',
          }}
        >
          Before we begin, what&apos;s your name?
        </h1>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', alignItems: 'center' }}>
          <input
            type="text"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (hint) setHint(false);
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder="Your name..."
            autoFocus
            maxLength={48}
            readOnly={exiting}
            aria-label="Your name"
            className="font-editorial"
            style={{
              width: '100%',
              maxWidth: '320px',
              padding: '0.82rem 1.35rem',
              borderRadius: '999px',
              border: hint
                ? '1px solid rgba(255, 196, 158, 0.8)'
                : focused
                  ? '1px solid rgba(255, 244, 218, 0.62)'
                  : '1px solid rgba(255, 248, 236, 0.24)',
              backgroundColor: focused ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.08)',
              boxShadow: focused ? '0 0 24px rgba(255, 224, 178, 0.18)' : 'none',
              color: '#fffcf7',
              fontSize: '1.3rem',
              textAlign: 'center',
              outline: 'none',
              letterSpacing: '0.03em',
              transition: 'border-color 0.25s ease, background-color 0.25s ease, box-shadow 0.25s ease',
            }}
          />

          {hint && (
            <p
              className="font-ui"
              style={{
                fontSize: '0.78rem',
                color: 'rgba(255, 214, 178, 0.88)',
                margin: '-0.35rem 0 0',
              }}
            >
              Please enter your name to begin.
            </p>
          )}

          <button
            type="submit"
            disabled={exiting}
            className="font-ui"
            style={{
              marginTop: '0.35rem',
              padding: '0.85rem 2.75rem',
              borderRadius: '999px',
              border: '1px solid rgba(255, 242, 214, 0.42)',
              background:
                'linear-gradient(135deg, rgba(255, 244, 224, 0.22) 0%, rgba(196, 220, 255, 0.16) 100%)',
              color: '#fffaf2',
              fontSize: '0.88rem',
              fontWeight: 500,
              letterSpacing: '0.2em',
              textTransform: 'uppercase',
              cursor: exiting ? 'default' : 'pointer',
              boxShadow: '0 8px 30px rgba(0, 0, 0, 0.28)',
              transition: 'transform 0.25s ease, background 0.25s ease, border-color 0.25s ease',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.transform = 'translateY(-1px)';
              e.currentTarget.style.borderColor = 'rgba(255, 246, 226, 0.75)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.transform = 'translateY(0)';
              e.currentTarget.style.borderColor = 'rgba(255, 242, 214, 0.42)';
            }}
          >
            Enter
          </button>
        </div>
      </form>
    </div>
  );
}
