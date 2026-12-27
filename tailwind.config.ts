import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      // Phase P3: soft blue glow used sparingly (primary actions, focus rings).
      boxShadow: {
        glow: "0 0 24px rgba(56, 189, 248, 0.28)",
        card: "0 18px 40px rgba(0, 0, 0, 0.35)",
      },
    },
  },
  plugins: [],
};

export default config;
