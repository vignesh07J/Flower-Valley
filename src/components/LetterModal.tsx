import { useEffect, useRef } from 'react';
import { LETTER_CONFIG, formatLetterText } from '../config/letterConfig';

interface LetterModalProps {
  visible: boolean;
  visitorName: string;
  onClose: () => void;
  onFinish: () => void;
}

export function LetterModal({ visible, visitorName, onClose, onFinish }: LetterModalProps) {
  const actionTriggeredRef = useRef(false);

  useEffect(() => {
    if (visible) {
      actionTriggeredRef.current = false;
    }
  }, [visible]);

  if (!visible) return null;

  const salutation = formatLetterText(LETTER_CONFIG.salutation, visitorName);
  const paragraphs = LETTER_CONFIG.paragraphs.map((p) => formatLetterText(p, visitorName));
  const closing = formatLetterText(LETTER_CONFIG.closing, visitorName);
  const signature = formatLetterText(LETTER_CONFIG.signature, visitorName);
  const postscript = LETTER_CONFIG.postscript
    ? formatLetterText(LETTER_CONFIG.postscript, visitorName)
    : null;

  const handleFinish = () => {
    if (actionTriggeredRef.current) return;
    actionTriggeredRef.current = true;
    onFinish();
  };

  const handleClose = () => {
    if (actionTriggeredRef.current) return;
    actionTriggeredRef.current = true;
    onClose();
  };

  return (
    <div
      className="letter-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Personal Letter"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 35,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        background: 'radial-gradient(circle at 50% 45%, rgba(28, 26, 22, 0.24), rgba(10, 14, 16, 0.64))',
        backdropFilter: 'blur(3px)',
        WebkitBackdropFilter: 'blur(3px)',
      }}
    >
      {/* Unfolded Textured Cream Cotton Paper */}
      <article
        className="stationery-paper animate-paper-unfold stationery-scroll"
        style={{
          position: 'relative',
          flex: '0 1 auto',
          minHeight: 0,
          width: 'min(640px, 100%)',
          maxHeight: '100%',
          overflowY: 'auto',
          overflowX: 'hidden',
          borderRadius: '6px',
          padding: 'clamp(1.25rem, 3.2vh, 2.5rem) clamp(1.2rem, 4.4vw, 3.2rem)',
          color: '#33271e',
          border: '1px solid rgba(168, 142, 104, 0.36)',
          overflowWrap: 'break-word',
        }}
      >
        {/* Subtle horizontal & vertical paper fold creases */}
        <div
          className="stationery-crease-h"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: '50%',
            height: '12px',
            pointerEvents: 'none',
            transform: 'translateY(-50%)',
          }}
        />
        <div
          className="stationery-crease-v"
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: '50%',
            width: '12px',
            pointerEvents: 'none',
            transform: 'translateX(-50%)',
          }}
        />

        {/* Delicate pressed botanical flourish watermark */}
        <svg
          width="48"
          height="48"
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: 'clamp(0.85rem, 2vh, 1.35rem)',
            right: 'clamp(0.85rem, 2.4vw, 1.45rem)',
            opacity: 0.24,
            pointerEvents: 'none',
          }}
        >
          <path
            d="M32 54 C32 40 31 28 32 14"
            stroke="#5a6646"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <path
            d="M32 38 C24 34 20 28 22 23 C27 25 30 30 32 38 Z"
            fill="#7a8962"
          />
          <path
            d="M32 32 C40 28 44 22 42 17 C37 19 34 24 32 32 Z"
            fill="#7a8962"
          />
          <circle cx="32" cy="14" r="4.5" fill="#d48952" />
          <circle cx="26" cy="12" r="3" fill="#e9c896" />
          <circle cx="38" cy="12" r="3" fill="#e9c896" />
          <circle cx="32" cy="8" r="3" fill="#e9c896" />
        </svg>

        {/* Postmark */}
        <p
          className="font-editorial animate-ink-reveal"
          style={{
            fontSize: 'clamp(0.78rem, 1.4vw, 0.88rem)',
            fontStyle: 'italic',
            letterSpacing: '0.09em',
            color: 'rgba(86, 67, 48, 0.78)',
            margin: '0 0 clamp(0.65rem, 1.6vh, 1.15rem)',
            paddingRight: '2.4rem',
            animationDelay: '0.25s',
          }}
        >
          {LETTER_CONFIG.postmark}
        </p>

        {/* Handwritten Salutation */}
        <h2
          className="font-handwritten animate-ink-reveal"
          style={{
            fontSize: 'clamp(1.65rem, min(3.8vw, 4.4vh), 2.3rem)',
            fontWeight: 600,
            lineHeight: 1.15,
            color: '#2b2019',
            margin: '0 0 clamp(0.65rem, 1.5vh, 1.05rem)',
            animationDelay: '0.45s',
          }}
        >
          {salutation}
        </h2>

        {/* Body Paragraphs */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'clamp(0.62rem, 1.35vh, 0.95rem)',
          }}
        >
          {paragraphs.map((text, idx) => (
            <p
              key={idx}
              className="font-handwritten animate-ink-reveal"
              style={{
                fontSize: 'clamp(1.2rem, min(2.45vw, 2.55vh), 1.5rem)',
                lineHeight: 1.38,
                color: '#33271e',
                margin: 0,
                letterSpacing: '0.006em',
                userSelect: 'text',
                animationDelay: `${0.7 + idx * 0.28}s`,
              }}
            >
              {text}
            </p>
          ))}
        </div>

        {/* Closing & Signature */}
        <div
          className="animate-ink-reveal"
          style={{
            marginTop: 'clamp(1rem, 2.4vh, 1.7rem)',
            textAlign: 'right',
            paddingRight: '0.35rem',
            animationDelay: `${0.75 + paragraphs.length * 0.28}s`,
          }}
        >
          <p
            className="font-handwritten"
            style={{
              fontSize: 'clamp(1.25rem, min(2.4vw, 2.6vh), 1.48rem)',
              color: '#4a3a2d',
              margin: '0 0 0.18rem',
            }}
          >
            {closing}
          </p>
          <p
            className="font-handwritten"
            style={{
              fontSize: 'clamp(1.58rem, min(3.1vw, 3.4vh), 1.9rem)',
              fontWeight: 600,
              color: '#2a1f18',
              margin: 0,
            }}
          >
            {signature}
          </p>
        </div>

        {postscript && (
          <p
            className="font-handwritten animate-ink-reveal"
            style={{
              margin: 'clamp(0.85rem, 1.9vh, 1.35rem) 0 0',
              paddingTop: 'clamp(0.55rem, 1.2vh, 0.85rem)',
              borderTop: '1px solid rgba(136, 112, 82, 0.22)',
              fontSize: 'clamp(1.1rem, min(2.15vw, 2.2vh), 1.28rem)',
              lineHeight: 1.32,
              color: 'rgba(66, 51, 39, 0.88)',
              animationDelay: `${0.95 + paragraphs.length * 0.28}s`,
            }}
          >
            {postscript}
          </p>
        )}
      </article>

      {/* Minimal closing actions always visible beneath the letter */}
      <div
        className="animate-ink-reveal"
        style={{
          flexShrink: 0,
          marginTop: 'clamp(0.75rem, 1.8vh, 1.15rem)',
          display: 'flex',
          gap: '0.7rem',
          flexWrap: 'wrap',
          justifyContent: 'center',
          width: 'min(640px, 100%)',
          animationDelay: `${1.1 + paragraphs.length * 0.28}s`,
        }}
      >
        <button
          type="button"
          onClick={handleFinish}
          className="font-editorial letter-action-btn letter-action-btn--primary"
          style={{
            minHeight: '42px',
            padding: '0.58rem clamp(1.35rem, 4vw, 1.95rem)',
            borderRadius: '999px',
            border: '1px solid rgba(255, 248, 236, 0.56)',
            backgroundColor: 'rgba(32, 46, 36, 0.72)',
            backdropFilter: 'blur(10px)',
            color: '#fcf7ee',
            fontSize: 'clamp(0.98rem, 2.4vw, 1.08rem)',
            letterSpacing: '0.06em',
            cursor: 'pointer',
          }}
        >
          Finish
        </button>
        <button
          type="button"
          onClick={handleClose}
          className="font-editorial letter-action-btn"
          style={{
            minHeight: '42px',
            padding: '0.58rem clamp(1.2rem, 3.6vw, 1.85rem)',
            borderRadius: '999px',
            border: '1px solid rgba(255, 248, 236, 0.36)',
            backgroundColor: 'rgba(24, 34, 28, 0.48)',
            backdropFilter: 'blur(10px)',
            color: '#fcf7ee',
            fontSize: 'clamp(0.96rem, 2.3vw, 1.05rem)',
            letterSpacing: '0.06em',
            cursor: 'pointer',
          }}
        >
          Return to Envelope
        </button>
      </div>
    </div>
  );
}
