import express from "express";
import { GoogleGenAI } from "@google/genai";
import { SYSTEM_PROMPT } from "./prompt.js";
import { tools, runTool } from "./tools.js";

const app = express();
app.use(express.json(), express.static("public"));
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

app.post("/api/chat", async (req, res) => {
  const { message } = req.body;
  console.log("customer said:", message);
  const result = await ai.models.generateContent({
    model: process.env.MODEL,
    contents: message,
    config: { systemInstruction: SYSTEM_PROMPT, tools },
  });
  for (const call of result.functionCalls ?? []) await runTool(call);
  res.json({ reply: result.text });
});

app.listen(3000);
