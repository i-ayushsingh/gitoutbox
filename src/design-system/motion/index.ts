export const MOTION_DURATION_MS = {
  instant: 0,
  press: 90,
  tooltipExit: 90,
  menuExit: 100,
  hover: 110,
  tooltipEnter: 110,
  exit: 130,
  menuEnter: 140,
  tab: 140,
  nav: 160,
  dialogEnter: 180,
  sidebar: 200,
  panel: 200,
  slow: 280,
  max: 320,
} as const;

export const MOTION_EASING = {
  standard: "cubic-bezier(0.2, 0, 0, 1)",
  enter: "cubic-bezier(0.16, 1, 0.3, 1)",
  exit: "cubic-bezier(0.4, 0, 1, 1)",
  smooth: "cubic-bezier(0.4, 0, 0.2, 1)",
  progress: "linear",
} as const;
