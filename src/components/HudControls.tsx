import { ArrowLeft, Maximize2, Minimize2, Mountain, Volume2, VolumeX } from 'lucide-react';
import type { ExperiencePhase } from '../types/experience';

interface HudControlsProps {
  phase: ExperiencePhase;
  visitorName: string;
  muted: boolean;
  isFullscreen: boolean;
  viewingValley: boolean;
  onToggleMute: () => void;
  onToggleFullscreen: () => void;
  onToggleValleyView: () => void;
  onWalkThroughFlowers: () => void;
  onCheckLetterbox: () => void;
  onOpenLetter: () => void;
  onReplay: () => void;
  onExploreValley: () => void;
}

export function HudControls({
  phase,
  visitorName,
  muted,
  isFullscreen,
  viewingValley,
  onToggleMute,
  onToggleFullscreen,
  onToggleValleyView,
  onWalkThroughFlowers,
  onCheckLetterbox,
  onOpenLetter,
  onReplay,
  onExploreValley,
}: HudControlsProps) {
  const showUtilityBar = phase !== 'loading';
  const showWalkButton = phase === 'valley_ready';
  const showWalkHint = phase === 'walking';
  const showValleyViewToggle = phase === 'letterbox_ready' || phase === 'envelope_ready';
  const showCheckButton = phase === 'letterbox_ready' && !viewingValley;
  const showOpenLetterButton = phase === 'envelope_ready' && !viewingValley;
  const showEndingControls = phase === 'ending';

  const isTouchDevice =
    typeof window !== 'undefined' &&
    ('ontouchstart' in window || navigator.maxTouchPoints > 0);

  return (
    <>
      {/* Top-left subtle optional Valley View camera toggle at the mailbox */}
      {showValleyViewToggle && (
        <button
          type="button"
          onClick={onToggleValleyView}
          aria-label={viewingValley ? 'Return to Mailbox' : 'View Valley'}
          className="font-ui"
          style={{
            position: 'fixed',
            top: 'max(1.1rem, env(safe-area-inset-top))',
            left: 'max(1.1rem, env(safe-area-inset-left))',
            zIndex: 40,
            height: '40px',
            padding: '0 0.95rem',
            borderRadius: '999px',
            border: '1px solid rgba(255, 252, 246, 0.24)',
            backgroundColor: 'rgba(18, 24, 34, 0.38)',
            backdropFilter: 'blur(10px)',
            color: 'rgba(255, 252, 246, 0.9)',
            display: 'flex',
            alignItems: 'center',
            gap: '0.45rem',
            fontSize: '0.73rem',
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            whiteSpace: 'nowrap',
            cursor: 'pointer',
            transition: 'background-color 0.2s ease, border-color 0.2s ease',
          }}
        >
          {viewingValley ? (
            <ArrowLeft size={14} strokeWidth={1.8} />
          ) : (
            <Mountain size={14} strokeWidth={1.7} />
          )}
          <span>{viewingValley ? 'Return to Mailbox' : 'View Valley'}</span>
        </button>
      )}

      {/* Top-right subtle Sound & Fullscreen controls */}
      {showUtilityBar && (
        <div
          style={{
            position: 'fixed',
            top: 'max(1.1rem, env(safe-area-inset-top))',
            right: 'max(1.1rem, env(safe-area-inset-right))',
            zIndex: 40,
            display: 'flex',
            alignItems: 'center',
            gap: '0.55rem',
          }}
        >
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={muted ? 'Turn sound on' : 'Turn sound off'}
            title={muted ? 'Sound On' : 'Sound Off'}
            style={iconButtonStyle}
          >
            {muted ? <VolumeX size={17} strokeWidth={1.7} /> : <Volume2 size={17} strokeWidth={1.7} />}
          </button>

          <button
            type="button"
            onClick={onToggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            style={iconButtonStyle}
          >
            {isFullscreen ? (
              <Minimize2 size={17} strokeWidth={1.7} />
            ) : (
              <Maximize2 size={17} strokeWidth={1.7} />
            )}
          </button>
        </div>
      )}

      {/* Scene 4 -> 5: "Walk Through the Flowers" */}
      {showWalkButton && (
        <div style={bottomActionContainerStyle}>
          <p
            className="font-editorial"
            style={{
              fontSize: 'clamp(1.15rem, 2.5vw, 1.45rem)',
              fontStyle: 'italic',
              color: 'rgba(255, 252, 246, 0.94)',
              textShadow: '0 2px 18px rgba(15, 26, 20, 0.65)',
              marginBottom: '0.85rem',
            }}
          >
            Welcome to your valley, {visitorName || 'you'}
          </p>
          <button
            type="button"
            onClick={onWalkThroughFlowers}
            className="font-editorial"
            style={valleyButtonStyle}
          >
            Walk Through the Flowers
          </button>
        </div>
      )}

      {/* Scene 5: Unobtrusive interactive look-around hint while walking */}
      {showWalkHint && (
        <div
          style={{
            position: 'fixed',
            bottom: 'max(1.8rem, env(safe-area-inset-bottom))',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 25,
            pointerEvents: 'none',
            padding: '0.45rem 1.1rem',
            borderRadius: '999px',
            backgroundColor: 'rgba(20, 28, 24, 0.34)',
            border: '1px solid rgba(255, 255, 255, 0.18)',
            backdropFilter: 'blur(8px)',
          }}
        >
          <span
            className="font-ui"
            style={{
              fontSize: '0.75rem',
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              color: 'rgba(255, 252, 246, 0.86)',
            }}
          >
            {isTouchDevice ? 'Drag to look around' : 'Move mouse or drag to look around'}
          </span>
        </div>
      )}

      {/* Scene 6: "Check for a Letter" */}
      {showCheckButton && (
        <div style={bottomActionContainerStyle}>
          <button
            type="button"
            onClick={onCheckLetterbox}
            className="font-editorial"
            style={valleyButtonStyle}
          >
            Check for a Letter
          </button>
        </div>
      )}

      {/* Scene 6 -> 7: "Open the Letter" */}
      {showOpenLetterButton && (
        <div style={bottomActionContainerStyle}>
          <p
            className="font-editorial"
            style={{
              fontSize: '1.05rem',
              fontStyle: 'italic',
              color: 'rgba(255, 251, 242, 0.92)',
              textShadow: '0 2px 14px rgba(10, 14, 12, 0.72)',
              marginBottom: '0.75rem',
            }}
          >
            A letter is waiting inside for {visitorName || 'you'}
          </p>
          <button
            type="button"
            onClick={onOpenLetter}
            className="font-editorial"
            style={valleyButtonStyle}
          >
            Open the Letter
          </button>
        </div>
      )}

      {/* Scene 8: Minimal Emotional Ending Pause */}
      {showEndingControls && (
        <div
          style={{
            ...bottomActionContainerStyle,
            width: 'min(92vw, 520px)',
          }}
        >
          <div
            className="animate-ink-reveal"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '0.9rem',
              animationDelay: '1.45s',
            }}
          >
            <p
              className="font-editorial"
              style={{
                fontSize: 'clamp(1.2rem, 2.5vw, 1.5rem)',
                fontStyle: 'italic',
                color: 'rgba(255, 251, 242, 0.94)',
                textShadow: '0 2px 18px rgba(10, 14, 12, 0.72)',
                margin: 0,
              }}
            >
              This valley will always be here for you{visitorName ? `, ${visitorName}` : ''}.
            </p>
            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                onClick={onReplay}
                className="font-editorial"
                style={valleyButtonStyle}
              >
                Replay
              </button>
              <button
                type="button"
                onClick={onExploreValley}
                className="font-editorial"
                style={{
                  ...valleyButtonStyle,
                  background: 'rgba(18, 24, 24, 0.42)',
                  border: '1px solid rgba(255, 249, 236, 0.34)',
                }}
              >
                Stay in the Valley
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const iconButtonStyle: React.CSSProperties = {
  width: '40px',
  height: '40px',
  borderRadius: '999px',
  border: '1px solid rgba(255, 252, 246, 0.24)',
  backgroundColor: 'rgba(18, 24, 34, 0.38)',
  backdropFilter: 'blur(10px)',
  color: 'rgba(255, 252, 246, 0.92)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  transition: 'background-color 0.2s ease, transform 0.2s ease',
};

const bottomActionContainerStyle: React.CSSProperties = {
  position: 'fixed',
  bottom: 'max(2.4rem, env(safe-area-inset-bottom))',
  left: '50%',
  transform: 'translateX(-50%)',
  zIndex: 25,
  textAlign: 'center',
  width: 'min(92vw, 460px)',
  pointerEvents: 'auto',
};

const valleyButtonStyle: React.CSSProperties = {
  padding: '0.84rem clamp(1.3rem, 5vw, 2.3rem)',
  borderRadius: '999px',
  border: '1px solid rgba(255, 249, 236, 0.52)',
  background:
    'linear-gradient(140deg, rgba(32, 46, 36, 0.56) 0%, rgba(22, 32, 28, 0.68) 100%)',
  backdropFilter: 'blur(12px)',
  color: '#fffcf5',
  fontSize: 'clamp(1.02rem, 4vw, 1.22rem)',
  letterSpacing: '0.06em',
  cursor: 'pointer',
  boxShadow: '0 14px 40px rgba(10, 18, 12, 0.36)',
  transition: 'transform 0.25s ease, background 0.25s ease, border-color 0.25s ease',
};
