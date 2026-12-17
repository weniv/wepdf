// 편집 화면 곳곳(쪽, 쪽 목록, 도구 막대)이 함께 쓰는 편집기 상태와 동작 (App.jsx가 만든다)
import { createContext, useContext } from "react";

export const EditorContext = createContext(null);
export const useEditor = () => useContext(EditorContext);
