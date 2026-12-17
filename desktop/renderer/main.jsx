import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
import { installFonts } from "./lib/fonts.js";
import "./app.css";

// 글 상자 너비를 재기 전에 글꼴이 다 와 있어야 한다
installFonts().finally(() => {
  createRoot(document.getElementById("root")).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>
  );
});
