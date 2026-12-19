import type { Metadata } from "next";
import { isSupportedLanguage } from "@/lib/client-utils";
import "../globals.css";

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: "Learn Daily — One Concept a Day by Gnanamuthu G",
    description:
      "Master Dialogflow CX, Conversational AI, CES, and CCAIP — one article every morning by Gnanamuthu G. Real examples, quizzes, and expert insights.",
  };
}

export default async function LangLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;

  if (!isSupportedLanguage(lang)) return null;

  return (
    <div className="min-h-full flex flex-col">
      {children}
    </div>
  );
}
