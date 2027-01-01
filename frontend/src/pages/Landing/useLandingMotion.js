import { useEffect, useRef } from 'react';

/** Coordinates decorative landing motion without changing the app's theme or data state. */
export default function useLandingMotion() {
  const rootRef = useRef(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
    const targets = root.querySelectorAll('.liquid-hero, .liquid-heading, .bento-tile, .story-copy-liquid, .story-art, .showcase-heading, .showcase-shell, .liquid-final-card');
    const observer = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
      entries.forEach(entry => {
        entry.target.classList.toggle('motion-visible', entry.isIntersecting);
        if (entry.isIntersecting && !entry.target.classList.contains('liquid-hero')) entry.target.classList.add('motion-revealed');
      });
    }, { threshold: 0.12 }) : null;
    targets.forEach(target => observer?.observe(target));

    const hero = root.querySelector('.liquid-hero');
    let frame = 0;
    let x = 50;
    let y = 50;
    const update = () => {
      frame = 0;
      hero?.style.setProperty('--spot-x', `${x}%`);
      hero?.style.setProperty('--spot-y', `${y}%`);
    };
    const onPointerMove = event => {
      if (reducedMotion.matches || !finePointer.matches || !hero) return;
      const bounds = hero.getBoundingClientRect();
      x = Math.max(0, Math.min(100, ((event.clientX - bounds.left) / bounds.width) * 100));
      y = Math.max(0, Math.min(100, ((event.clientY - bounds.top) / bounds.height) * 100));
      if (!frame) frame = requestAnimationFrame(update);
    };
    hero?.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      observer?.disconnect();
      hero?.removeEventListener('pointermove', onPointerMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return rootRef;
}
