"use client";

import React, { createContext, useContext } from "react";
import useTranslationState from "@/app/hooks/useTranslationState";

type TranslationState = ReturnType<typeof useTranslationState> & { isSubtitle: boolean };
const TranslationContext = createContext<TranslationState | null>(null);

export const TranslationProvider = ({ children, isSubtitle = false }: { children: React.ReactNode; isSubtitle?: boolean }) => {
  const translationState = useTranslationState();
  return <TranslationContext.Provider value={{ ...translationState, isSubtitle }}>{children}</TranslationContext.Provider>;
};

export const useTranslationContext = () => {
  const context = useContext(TranslationContext);
  if (!context) {
    throw new Error("useTranslationContext must be used within a TranslationProvider");
  }
  return context;
};
