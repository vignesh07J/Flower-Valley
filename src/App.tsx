import { useEffect, useRef, useState } from 'react';
import { ExperienceEngine } from './engine/ExperienceEngine';
import type { ExperiencePhase } from './types/experience';
import { LoadingOverlay } from './components/LoadingOverlay';
import { WelcomeOverlay } from './components/WelcomeOverlay';
import { HudControls } from './components/HudControls';
import { LetterModal } from './components/LetterModal';

export function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ExperienceEngine | null>(null);

  const [phase, setPhase] = useState<ExperiencePhase>('loading');
  const [loadProgress, setLoadProgress] = useState(5);
  const [loadLabel, setLoadLabel] = useState('Awakening the sky...');
  const [visitorName, setVisitorName] = useState('');
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [viewingValley, setViewingValley] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    try {
      const engine = new ExperienceEngine(container, {
        onLoadProgress: (progress, label) => {
          setLoadProgress(progress);
          setLoadLabel(label);
        },
        onPhaseChange: (nextPhase) => {
          setPhase(nextPhase);
          if (nextPhase !== 'letterbox_ready' && nextPhase !== 'envelope_ready') {
            setViewingValley(false);
          }
        },
        onError: (msg) => {
          setErrorMsg(msg);
        },
      });
      engineRef.current = engine;

      const onFsChange = () => {
        setIsFullscreen(Boolean(document.fullscreenElement));
      };
      document.addEventListener('fullscreenchange', onFsChange);

      return () => {
        document.removeEventListener('fullscreenchange', onFsChange);
        engine.dispose();
        engineRef.current = null;
      };
    } catch (err) {
      console.error('3D initialization error:', err);
      setErrorMsg(
        'This experience requires WebGL hardware acceleration to render the 3D world.',
      );
    }
  }, []);

  const handleEnter = (name: string) => {
    setVisitorName(name);
    void engineRef.current?.startJourney(name);
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    engineRef.current?.setMuted(next);
  };

  const handleToggleValleyView = () => {
    const next = !viewingValley;
    setViewingValley(next);
    engineRef.current?.setMailboxValleyView(next);
  };

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be restricted in some embedded contexts; ignore gracefully
    }
  };

  if (errorMsg) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '2rem',
          background: '#050812',
          color: '#f5efe3',
          textAlign: 'center',
        }}
      >
        <div style={{ maxWidth: '460px' }}>
          <h1 className="font-editorial" style={{ fontSize: '2rem', marginBottom: '0.75rem' }}>
            Unable to Open the 3D World
          </h1>
          <p className="font-ui" style={{ opacity: 0.78, lineHeight: 1.6 }}>
            {errorMsg}
          </p>
        </div>
      </div>
    );
  }

  return (
    <main style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
      {/* Live Fullscreen WebGL Canvas Host */}
      <div
        ref={mountRef}
        style={{
          position: 'fixed',
          inset: 0,
          width: '100%',
          height: '100%',
          touchAction: 'none',
          cursor:
            phase === 'valley_ready' ||
            phase === 'walking' ||
            phase === 'letterbox_ready' ||
            phase === 'envelope_ready'
              ? 'grab'
              : 'default',
        }}
      />

      {/* Loading Screen */}
      <LoadingOverlay
        visible={phase === 'loading'}
        progress={loadProgress}
        label={loadLabel}
      />

      {/* Scene 1: Welcome Name Entry */}
      <WelcomeOverlay visible={phase === 'welcome'} onEnter={handleEnter} />

      {/* Minimal Environmental HUD & Contextual Prompts */}
      <HudControls
        phase={phase}
        visitorName={visitorName}
        muted={muted}
        isFullscreen={isFullscreen}
        viewingValley={viewingValley}
        onToggleMute={handleToggleMute}
        onToggleFullscreen={() => void handleToggleFullscreen()}
        onToggleValleyView={handleToggleValleyView}
        onWalkThroughFlowers={() => engineRef.current?.startWalking()}
        onCheckLetterbox={() => engineRef.current?.checkLetterbox()}
        onOpenLetter={() => engineRef.current?.openLetter()}
        onReplay={() => engineRef.current?.replayJourney()}
        onExploreValley={() => engineRef.current?.returnToValleyFromEnding()}
      />

      {/* Scene 7: Unfolded Handwritten Personal Letter */}
      <LetterModal
        visible={phase === 'letter_open'}
        visitorName={visitorName}
        onClose={() => engineRef.current?.closeLetter()}
        onFinish={() => engineRef.current?.finishLetter()}
      />
    </main>
  );
}

export default App;
