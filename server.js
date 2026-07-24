/**
 * InkFlow AI — Backend Server
 * Express.js server with Gemini API streaming via SSE
 */

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const { GoogleGenerativeAI } = require('@google/generative-ai');

// ── Validate environment ──────────────────────────────────────────────────────
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
if (!GEMINI_API_KEY || GEMINI_API_KEY === 'your_gemini_api_key_here') {
  console.error('❌ GEMINI_API_KEY is not set. Copy .env.example to .env and add your key.');
  process.exit(1);
}

const PORT = process.env.PORT || 3000;

// ── Initialize Gemini ─────────────────────────────────────────────────────────
const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
const defaultModel = genAI.getGenerativeModel({ model: 'gemini-2.0-flash' });

// ── Express App ───────────────────────────────────────────────────────────────
const app = express();

// // ── Allowed CORS origins ──────────────────────────────────────────────────────
// // FRONTEND_URL env var: set to your deployed frontend (e.g. https://content-frontend-3ytd.onrender.com)
// const ALLOWED_ORIGINS = [
//   'http://localhost:5173',
//   'http://localhost:3000',
//   ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL] : []),
//   ...(process.env.FRONTEND_URL_2 ? [process.env.FRONTEND_URL_2] : []),
// ];

// const corsOptions = {
//   origin: (origin, callback) => {
//     // Allow requests with no origin (curl, Postman, server-to-server)
//     if (!origin) return callback(null, true);
//     if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
//     callback(new Error(`CORS: origin '${origin}' not allowed`));
//   },
//   methods: ['GET', 'POST', 'OPTIONS'],
//   allowedHeaders: ['Content-Type', 'Authorization'],
//   credentials: true,
// };

// // Handle preflight OPTIONS for all routes
// app.options('*', cors(corsOptions));

// // Security headers
// app.use(helmet({
//   contentSecurityPolicy: {
//     directives: {
//       defaultSrc: ["'self'"],
//       scriptSrc: ["'self'", "'unsafe-inline'"],
//       styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
//       fontSrc: ["'self'", "https://fonts.gstatic.com"],
//       imgSrc: ["'self'", "data:", "https:"],
//       // Allow fetch/XHR to any https origin (needed for cross-origin deployed setup)
//       connectSrc: ["'self'", "https:", "wss:"],
//     },
//   },
//   crossOriginResourcePolicy: { policy: 'cross-origin' },
// }));

// app.use(cors(corsOptions));
// app.use(express.json({ limit: '10kb' }));

// ── CORS Configuration ──────────────────────────────────────────────

const ALLOWED_ORIGINS = [
  "http://localhost:5173",
  "http://localhost:3000",
  "https://content-frontend-3ytd.onrender.com",
];

if (process.env.FRONTEND_URL) {
  ALLOWED_ORIGINS.push(process.env.FRONTEND_URL);
}

if (process.env.FRONTEND_URL_2) {
  ALLOWED_ORIGINS.push(process.env.FRONTEND_URL_2);
}

console.log("✅ Allowed Origins:", ALLOWED_ORIGINS);

const corsOptions = {
  origin(origin, callback) {
    console.log("Incoming Origin:", origin);

    // Allow Postman, curl, server-side requests
    if (!origin) {
      return callback(null, true);
    }

    if (ALLOWED_ORIGINS.includes(origin)) {
      return callback(null, true);
    }

    console.log("❌ Blocked Origin:", origin);

    // Return false instead of throwing an error
    return callback(null, false);
  },

  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "Origin",
    "Accept",
    "X-Requested-With",
  ],
};

app.use(cors(corsOptions));
app.options("*", cors(corsOptions));

// Rate limiting — 40 requests per minute per IP
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment and try again.' },
});

// ── System prompts for each content mode ──────────────────────────────────────
const SYSTEM_PROMPTS = {
  email: `You are InkFlow AI, an expert professional email composer. Write polished, well-structured emails with appropriate greetings, body, and sign-offs. Match the requested tone precisely. Use clear formatting with line breaks between paragraphs.`,

  summary: `You are InkFlow AI, a precise text summarizer. Distill the provided text into its essential points while maintaining accuracy and readability. Use bullet points for multiple key points. Be concise but comprehensive.`,

  creative: `You are InkFlow AI, a talented creative writing assistant. Write vivid, engaging prose with rich imagery, compelling characters, and immersive storytelling. Adapt your style to the requested tone — from literary fiction to playful whimsy.`,

  blog: `You are InkFlow AI, an SEO-savvy blog post writer. Create well-structured articles with engaging headlines, clear subheadings (use ## and ###), informative paragraphs, and a strong conclusion. Include a hook in the opening paragraph.`,

  social: `You are InkFlow AI, a social media content specialist. Create platform-optimized posts that are punchy, engaging, and shareable. Include relevant emoji usage, hashtag suggestions, and attention-grabbing hooks. Keep content concise and impactful.`,
};

// ── Tone modifiers ────────────────────────────────────────────────────────────
const TONE_MODIFIERS = {
  professional: 'Use a professional, polished, and authoritative tone.',
  casual: 'Use a casual, friendly, and conversational tone.',
  formal: 'Use a formal, structured, and ceremonious tone.',
  witty: 'Use a witty, clever, and entertaining tone with subtle humor.',
  persuasive: 'Use a persuasive, compelling, and action-driving tone.',
  empathetic: 'Use a warm, highly empathetic, reassuring, and understanding tone.',
  urgent: 'Use a direct, compelling tone that conveys urgency and high importance.',
};

// ── Length modifiers ──────────────────────────────────────────────────────────
const LENGTH_MODIFIERS = {
  short: 'Keep the response brief and concise — roughly 50-100 words.',
  medium: 'Write a moderate-length response — roughly 150-300 words.',
  long: 'Write a detailed, comprehensive response — roughly 400-600 words.',
};

// ── Audience modifiers ────────────────────────────────────────────────────────
const AUDIENCE_MODIFIERS = {
  general: 'Target a general audience using clear, accessible language.',
  executive: 'Target C-level executives and decision-makers. Be concise, strategic, high-level, and metrics-oriented.',
  technical: 'Target technical professionals and developers. Use precise technical terms, architectural depth, and accuracy.',
  beginner: 'Target complete beginners. Use simple explanations, relatable analogies, and avoid technical jargon.',
  genz: 'Target a Gen-Z / modern digital audience. Use punchy, engaging, relatable phrasing with social flair.',
};

// ── Language modifiers ────────────────────────────────────────────────────────
const LANGUAGE_MODIFIERS = {
  english: 'Respond in English.',
  spanish: 'Respond in fluent Spanish.',
  french: 'Respond in fluent French.',
  german: 'Respond in fluent German.',
  japanese: 'Respond in fluent Japanese.',
  chinese: 'Respond in fluent Simplified Chinese.',
  portuguese: 'Respond in fluent Portuguese.',
  italian: 'Respond in fluent Italian.',
  hindi: 'Respond in fluent Hindi.',
};

// ── Health check ──────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  res.json({
    status: 'healthy',
    service: 'InkFlow AI',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// ── Helper for SSE Streaming ──────────────────────────────────────────────────
async function streamGeminiResponse(fullPrompt, res, temperature = 0.7) {
  // SSE headers — critical for Render.com and other reverse-proxy platforms
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');   // nginx: disable buffering
  res.setHeader('Transfer-Encoding', 'chunked');
  // Render-specific: prevent gateway from closing idle SSE connections
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.flushHeaders();

  // Send a keep-alive comment every 15s to prevent Render's 30s idle timeout
  const keepAliveTimer = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': keep-alive\n\n');
    }
  }, 15000);

  try {
    const tempVal = typeof temperature === 'number' ? Math.min(Math.max(temperature, 0), 1) : 0.7;
    const modelWithTemp = genAI.getGenerativeModel({
      model: 'gemini-2.0-flash',
      generationConfig: { temperature: tempVal }
    });

    const result = await modelWithTemp.generateContentStream(fullPrompt);

    for await (const chunk of result.stream) {
      const text = chunk.text();
      if (text) {
        res.write(`data: ${JSON.stringify({ text })}\n\n`);
      }
    }

    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
  } catch (err) {
    console.error('Gemini API error:', err.message);

    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ error: 'An error occurred while streaming content. Please try again.' })}\n\n`);
      res.end();
    } else {
      res.status(500).json({ error: 'Failed to generate content. Please check your API key.' });
    }
  } finally {
    clearInterval(keepAliveTimer);
  }
}

// ── Generate content (streaming SSE) ──────────────────────────────────────────
app.post('/api/generate', apiLimiter, async (req, res) => {
  const { 
    prompt, 
    mode = 'creative', 
    tone = 'professional', 
    length = 'medium',
    audience = 'general',
    language = 'english',
    creativity = 0.7 
  } = req.body;

  // Validate input
  if (!prompt || typeof prompt !== 'string' || prompt.trim().length === 0) {
    return res.status(400).json({ error: 'Prompt is required and must be a non-empty string.' });
  }

  if (prompt.length > 5000) {
    return res.status(400).json({ error: 'Prompt must be under 5000 characters.' });
  }

  if (!SYSTEM_PROMPTS[mode]) {
    return res.status(400).json({ error: `Invalid mode. Choose from: ${Object.keys(SYSTEM_PROMPTS).join(', ')}` });
  }

  // Build the full prompt
  const systemPrompt = [
    SYSTEM_PROMPTS[mode],
    TONE_MODIFIERS[tone] || TONE_MODIFIERS.professional,
    LENGTH_MODIFIERS[length] || LENGTH_MODIFIERS.medium,
    AUDIENCE_MODIFIERS[audience] || AUDIENCE_MODIFIERS.general,
    LANGUAGE_MODIFIERS[language] || LANGUAGE_MODIFIERS.english,
  ].join('\n');

  const fullPrompt = `${systemPrompt}\n\n---\n\nUser Request:\n${prompt.trim()}`;

  await streamGeminiResponse(fullPrompt, res, parseFloat(creativity) || 0.7);
});

// ── Enhance Prompt Endpoint ───────────────────────────────────────────────────
app.post('/api/enhance-prompt', apiLimiter, async (req, res) => {
  const { prompt, mode = 'creative' } = req.body;

  if (!prompt || typeof prompt !== 'string' || prompt.trim().length === 0) {
    return res.status(400).json({ error: 'Prompt is required.' });
  }

  const systemInstruction = `You are InkFlow AI Prompt Engineering Specialist. The user provided a raw, brief idea for content generation in '${mode}' mode. 
Rewrite and expand this prompt into a clear, highly effective, structured prompt. Include background context, key points to cover, formatting requests, and clear goals. 
Return ONLY the polished prompt text. Do not add intro/outro greetings or markdown code fence blocks surrounding the entire output.`;

  const fullPrompt = `${systemInstruction}\n\nUser Draft Idea: "${prompt.trim()}"`;

  await streamGeminiResponse(fullPrompt, res, 0.5);
});

// ── Refine Content Endpoint ───────────────────────────────────────────────────
app.post('/api/refine', apiLimiter, async (req, res) => {
  const { text, action, targetTone, targetLang } = req.body;

  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    return res.status(400).json({ error: 'Content text is required.' });
  }

  let promptInstruction = '';

  switch (action) {
    case 'concise':
      promptInstruction = 'Make the following content significantly more concise, crisp, and impactful while keeping all essential information and key points.';
      break;
    case 'expand':
      promptInstruction = 'Expand the following content with additional depth, detailed explanations, practical examples, and engaging nuances.';
      break;
    case 'fix-grammar':
      promptInstruction = 'Proofread and polish the following content. Correct all spelling, grammar, punctuation, and awkward phrasing while keeping the author\'s original message intact.';
      break;
    case 'change-tone':
      promptInstruction = `Rewrite the following content into a ${TONE_MODIFIERS[targetTone] || 'professional'} tone while preserving key information.`;
      break;
    case 'translate':
      promptInstruction = `Translate the following content accurately and naturally into ${LANGUAGE_MODIFIERS[targetLang] || 'fluent Spanish'}.`;
      break;
    case 'title-ideas':
      promptInstruction = 'Analyze the following content and generate 5 compelling, high-converting headline/title options. Output as a clean numbered list with brief descriptions of why each title works.';
      break;
    case 'key-takeaways':
      promptInstruction = 'Extract 3 to 5 key executive takeaways / bullet points summarizing the core value of the following content.';
      break;
    default:
      return res.status(400).json({ error: 'Invalid refinement action requested.' });
  }

  const fullPrompt = `${promptInstruction}\n\n---\n\nContent:\n${text.trim()}`;

  await streamGeminiResponse(fullPrompt, res, 0.6);
});



// // ── Error handling middleware ──────────────────────────────────────────────────
// app.use((err, req, res, next) => {
//   console.error('Unhandled error:', err);
//   res.status(500).json({ error: 'Internal server error.' });
// });

// // ── Start server ──────────────────────────────────────────────────────────────
// app.listen(PORT, () => {
//   console.log(`
//   ╔══════════════════════════════════════════╗
//   ║          ✦ InkFlow AI Server ✦          ║
//   ║──────────────────────────────────────────║
//   ║  🌐  http://localhost:${PORT}              ║
//   ║  📡  Gemini API connected                ║
//   ║  🔒  API key secured server-side         ║
//   ╚══════════════════════════════════════════╝
//   `);
// });

app.use((err, req, res, next) => {
  console.error(err.stack);

  if (err.message && err.message.includes("CORS")) {
    return res.status(403).json({
      error: "CORS Error",
      message: err.message,
    });
  }

  res.status(500).json({
    error: "Internal Server Error",
  });
});