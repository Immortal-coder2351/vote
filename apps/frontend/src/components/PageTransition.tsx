'use client';

import { ReactNode } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { usePathname } from 'next/navigation';

/**
 * PageTransition — wraps page content with Framer Motion layout animation.
 * Requirement 29.1: page transitions between 200–400ms.
 *
 * Uses AnimatePresence + motion.div with a 300ms fade+slide animation.
 * The pathname is used as the AnimatePresence key so transitions trigger on route changes.
 */

const PAGE_VARIANTS = {
  initial: {
    opacity: 0,
    y: 8,
  },
  animate: {
    opacity: 1,
    y: 0,
  },
  exit: {
    opacity: 0,
    y: -8,
  },
};

const PAGE_TRANSITION = {
  duration: 0.3, // 300ms — within the 200–400ms spec range
  ease: 'easeOut',
};

interface PageTransitionProps {
  children: ReactNode;
}

export function PageTransition({ children }: PageTransitionProps) {
  const pathname = usePathname();

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={pathname}
        variants={PAGE_VARIANTS}
        initial="initial"
        animate="animate"
        exit="exit"
        transition={PAGE_TRANSITION}
        className="flex-1"
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
