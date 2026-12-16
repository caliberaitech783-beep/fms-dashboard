/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        coal: {
          50: "#f8f9fd",
          100: "#edf0f8",
          200: "#d5def1",
          300: "#bcbfda",
          400: "#858aa6",
          500: "#626c89",
          600: "#505977",
          700: "#414763",
          800: "#333651",
          900: "#23253e",
          950: "#201a31"
        },
        ore: {
          50: "#f4effc",
          100: "#e9defb",
          200: "#d7c3f5",
          300: "#bf9fea",
          400: "#a17ada",
          500: "#8052bf",
          600: "#6236a2",
          700: "#522e90",
          800: "#432279"
        },
        safety: {
          green: "#1f9d74",
          amber: "#e3a008",
          red: "#d64545",
          blue: "#2f80ed"
        }
      },
      boxShadow: {
        command: "0 20px 50px -20px rgba(9,16,22,0.45)"
      }
    }
  },
  plugins: []
};
