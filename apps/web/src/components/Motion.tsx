import { AnimatePresence, animate, motion, useReducedMotion } from 'framer-motion';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';

export const EASE_EDITORIAL = [0.22, 1, 0.36, 1] as const;
export const SPRING_SNAPPY = { type: 'spring', stiffness: 440, damping: 34, mass: 0.85 } as const;

export const sectionStagger = {
  hidden: {},
  visible: {
    transition: {
      staggerChildren: 0.055,
      delayChildren: 0.02,
    },
  },
};

export const cardEntrance = {
  hidden: { opacity: 0, y: 12, scale: 0.992 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      duration: 0.42,
      ease: EASE_EDITORIAL,
    },
  },
};

export const rowEntrance = {
  hidden: { opacity: 0, x: -6 },
  visible: {
    opacity: 1,
    x: 0,
    transition: {
      duration: 0.3,
      ease: EASE_EDITORIAL,
    },
  },
};

export function PageEntrance({ routeKey, children }: { routeKey: string; children: ReactNode }) {
  return (
    <motion.div
      key={routeKey}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.34, ease: EASE_EDITORIAL }}
    >
      {children}
    </motion.div>
  );
}

export function AnimatedValue({ valueKey, children }: { valueKey: string; children: ReactNode }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={valueKey}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4 }}
        transition={{ duration: 0.16, ease: EASE_EDITORIAL }}
        style={{ display: 'inline-flex', alignItems: 'baseline', gap: '8px' }}
      >
        {children}
      </motion.span>
    </AnimatePresence>
  );
}

/** In-flow text transition safe for buttons, pills, and captions with zero layout jump. */
export function InlineTextSwap({ valueKey, children }: { valueKey: string; children: ReactNode }) {
  return (
    <motion.span
      key={valueKey}
      initial={{ opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: EASE_EDITORIAL }}
      style={{ display: 'inline-flex', alignItems: 'center' }}
    >
      {children}
    </motion.span>
  );
}

/** Smoothly counts numeric displays while keeping exact precision when resting. */
export function CountUpText({ value }: { value: string }) {
  const reduced = useReducedMotion();
  const clean = value.replaceAll(',', '').replace('…', '');
  const isNumeric = /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(clean);
  const numericTarget = isNumeric ? Number(clean) : Number.NaN;
  const decimals = isNumeric && clean.includes('.') ? Math.min(clean.split('.')[1]?.length ?? 0, 4) : 0;

  const prevRef = useRef<number>(Number.isFinite(numericTarget) ? numericTarget : 0);
  const [display, setDisplay] = useState<string>(value);

  useEffect(() => {
    if (reduced || !isNumeric || !Number.isFinite(numericTarget)) {
      setDisplay(value);
      return;
    }
    const start = prevRef.current;
    prevRef.current = numericTarget;
    if (Math.abs(start - numericTarget) < 1e-9) {
      setDisplay(value);
      return;
    }
    const controls = animate(start, numericTarget, {
      duration: 0.58,
      ease: EASE_EDITORIAL,
      onUpdate(latest) {
        if (decimals === 0) {
          setDisplay(Math.round(latest).toLocaleString('en'));
        } else {
          const fixed = latest.toFixed(decimals).replace(/\.?0+$/, '');
          const [intPart = '0', fracPart] = fixed.split('.');
          const grouped = Number(intPart).toLocaleString('en');
          setDisplay(fracPart ? `${grouped}.${fracPart}` : grouped);
        }
      },
      onComplete() {
        setDisplay(value);
      },
    });
    return () => controls.stop();
  }, [value, isNumeric, numericTarget, decimals, reduced]);

  return <>{display}</>;
}

/** Updates CSS --mx/--my spotlight coordinates with zero React state re-renders. */
export function useSpotlightMouse() {
  return (event: MouseEvent<HTMLElement>) => {
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${event.clientX - rect.left}px`);
    el.style.setProperty('--my', `${event.clientY - rect.top}px`);
  };
}

export function SlidingTabPill({ layoutId, className = 'tab-active-pill' }: { layoutId: string; className?: string }) {
  return <motion.span layoutId={layoutId} className={className} transition={SPRING_SNAPPY} aria-hidden="true" />;
}

const headlineContainer = {
  hidden: {},
  visible: {
    transition: {
      staggerChildren: 0.045,
      delayChildren: 0.03,
    },
  },
};

const headlineWord = {
  hidden: { opacity: 0, y: 14 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.44,
      ease: EASE_EDITORIAL,
    },
  },
};

/** Reveals headings word-by-word while keeping accessible text semantics intact. */
export function AnimatedHeadline({ text, className }: { text: string; className?: string }) {
  const reduced = useReducedMotion();
  if (reduced) return <h1 className={className}>{text}</h1>;
  const parts = text.split(/(\s+)/);
  return (
    <motion.h1
      className={className}
      variants={headlineContainer}
      initial="hidden"
      animate="visible"
      key={text}
    >
      {parts.map((part, index) => (
        /^\s+$/.test(part)
          ? <span key={index}>{part}</span>
          : (
            <span key={index} className="word-mask">
              <motion.span variants={headlineWord} className="word-reveal">
                {part}
              </motion.span>
            </span>
          )
      ))}
    </motion.h1>
  );
}

export function AnimatedEyebrow({ children, className = 'eyebrow' }: { children: ReactNode; className?: string }) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: -4, letterSpacing: '0.18em' }}
      animate={{ opacity: 0.84, y: 0, letterSpacing: '0.11em' }}
      transition={{ duration: 0.42, ease: EASE_EDITORIAL }}
    >
      {children}
    </motion.div>
  );
}

export function AnimatedSubtitle({ children, delay = 0.14 }: { children: ReactNode; delay?: number }) {
  return (
    <motion.p
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.36, delay, ease: EASE_EDITORIAL }}
    >
      {children}
    </motion.p>
  );
}
