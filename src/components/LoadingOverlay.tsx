interface LoadingOverlayProps {
  visible: boolean;
  progress: number;
  label: string;
}

export function LoadingOverlay({ visible, progress, label }: LoadingOverlayProps) {
  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 50,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background:
          'radial-gradient(circle at 50% 45%, rgba(16, 28, 52, 0.94), rgba(3, 6, 14, 0.99))',
        opacity: visible ? 1 : 0,
        pointerEvents: visible ? 'auto' : 'none',
        transition: 'opacity 1.1s cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      <div style={{ width: 'min(320px, 78vw)', textAlign: 'center' }}>
        <p
          className="font-editorial"
          style={{
            fontSize: '1.35rem',
            letterSpacing: '0.06em',
            color: 'rgba(246, 240, 228, 0.9)',
            marginBottom: '1.2rem',
            fontWeight: 400,
          }}
        >
          {label}
        </p>

        <div
          style={{
            width: '100%',
            height: '2px',
            borderRadius: '999px',
            backgroundColor: 'rgba(255, 255, 255, 0.14)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${Math.min(100, Math.max(4, progress))}%`,
              height: '100%',
              background:
                'linear-gradient(90deg, rgba(164, 206, 255, 0.7), rgba(255, 232, 186, 0.95))',
              transition: 'width 0.35s ease-out',
            }}
          />
        </div>

        <p
          className="font-ui"
          style={{
            marginTop: '0.75rem',
            fontSize: '0.72rem',
            letterSpacing: '0.18em',
            textTransform: 'uppercase',
            color: 'rgba(220, 226, 240, 0.55)',
          }}
        >
          {Math.round(progress)}%
        </p>
      </div>
    </div>
  );
}
