/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    screens: {
      xs: "475px",
      sm: "640px",
      md: "768px",
      lg: "1024px",
      xl: "1280px",
      "2xl": "1536px",
    },
    extend: {
      colors: {
        accent: "#0E7385",
        "brand-deep": "#3CC8D8",
        secondary: "#0e8c7f",
        muted: "#A9B8CC",
        surface: "#0C1C38",
        teal: {
          DEFAULT: "#178EA2",
          mid: "#2FB9CB",
        },
        navy: {
          DEFAULT: "#071328",
          deep: "#040A18",
          surface: "#0C1C38",
          raised: "#122749",
          panel: "#19325A",
        },
      },
      fontFamily: {
        sans: ["var(--font-poppins)", "Poppins", "system-ui", "sans-serif"],
        display: ["var(--font-righteous)", "var(--font-poppins)", "Poppins", "sans-serif"],
      },
      boxShadow: {
        glow: "0 0 28px rgba(14,115,133, 0.16)",
        dock: "0 -16px 48px rgba(0, 0, 0, 0.4)",
      },
      borderRadius: {
        card: "14px",
      },
      // Tailwind <3.4 has no numeric min-h/min-w scale; wire it to spacing so
      // min-h-11 / min-w-11 (used for 44px touch targets) actually emit CSS.
      minHeight: ({ theme }) => ({ ...theme("spacing") }),
      minWidth: ({ theme }) => ({ ...theme("spacing") }),
    },
  },
  plugins: [],
};
