import { Fragment, useState } from 'react';
import { ExternalLink, Send, Terminal } from 'lucide-react';
import type { SystemIntegrationStatus } from '../types/tracker.ts';

interface ChatMessage {
  id: string;
  sender: 'user' | 'bot';
  text: string;
  timestamp: string;
}

const BOT_COMMANDS = [
  { cmd: '/rustservers', desc: 'Топ серверов Rust по онлайну прямо сейчас' },
  { cmd: '/rustservers Magic', desc: 'Найти серверы Magic Rust и их IP для F1' },
  { cmd: '/find bernice', desc: 'Найти игрока на серверах Rust' },
  { cmd: '/start', desc: 'Приветствие и список всех команд' },
];

const BOT_AVATAR_PNG = '/src/assets/images/serverpulsee_avatar.png';

// Safe React renderer for Telegram's limited <b> and <code> tags without dangerouslySetInnerHTML
function renderSafeTelegramHtml(rawHtml: string) {
  const decodeEntities = (s: string) =>
    s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

  const lines = rawHtml.split('\n');

  return lines.map((line, lineIdx) => {
    const tokens: Array<{ type: 'text' | 'b' | 'code'; content: string }> = [];
    const regex = /<(b|code)>([\s\S]*?)<\/\1>/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(line)) !== null) {
      if (match.index > lastIndex) {
        tokens.push({
          type: 'text',
          content: decodeEntities(line.slice(lastIndex, match.index)),
        });
      }
      tokens.push({
        type: match[1] as 'b' | 'code',
        content: decodeEntities(match[2]),
      });
      lastIndex = regex.lastIndex;
    }

    if (lastIndex < line.length) {
      tokens.push({
        type: 'text',
        content: decodeEntities(line.slice(lastIndex)),
      });
    }

    return (
      <Fragment key={lineIdx}>
        {tokens.map((tok, i) => {
          if (tok.type === 'b') {
            return (
              <strong key={i} className="font-semibold text-white">
                {tok.content}
              </strong>
            );
          }
          if (tok.type === 'code') {
            return (
              <code
                key={i}
                className="px-1.5 py-0.5 bg-slate-950 border border-slate-800 rounded text-sky-300 text-xs font-mono"
              >
                {tok.content}
              </code>
            );
          }
          return <Fragment key={i}>{tok.content}</Fragment>;
        })}
        {lineIdx < lines.length - 1 && <br />}
      </Fragment>
    );
  });
}

export function TelegramBotView({ status }: { status: SystemIntegrationStatus | null }) {
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'init-1',
      sender: 'bot',
      text:
        '📡 <b>ServerPulsee Bot готов к работе</b>\n' +
        'Отправьте сюда ссылку на профиль Steam, SteamID, ник игрока (например <code>/find bernice</code>) или <code>/rustservers</code> — бот сразу покажет сервер и время онлайна.',
      timestamp: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
    },
  ]);

  const sendCommand = async (textToSend: string) => {
    const trimmed = textToSend.trim();
    if (!trimmed || sending) return;

    const now = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    setMessages((prev) => [
      ...prev,
      { id: `u_${Date.now()}`, sender: 'user', text: trimmed, timestamp: now },
    ]);
    setInput('');
    setSending(true);

    try {
      const res = await fetch('/api/bot/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: trimmed }),
      });
      const data = (await res.json()) as { html?: string; error?: string };
      setMessages((prev) => [
        ...prev,
        {
          id: `b_${Date.now()}`,
          sender: 'bot',
          text: data.html ?? data.error ?? 'Пустой ответ',
          timestamp: new Date().toLocaleTimeString('ru-RU', {
            hour: '2-digit',
            minute: '2-digit',
          }),
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `b_${Date.now()}`,
          sender: 'bot',
          text: `❌ Ошибка связи с сервером: ${
            err instanceof Error ? err.message : 'Неизвестная ошибка'
          }`,
          timestamp: new Date().toLocaleTimeString('ru-RU', {
            hour: '2-digit',
            minute: '2-digit',
          }),
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const botUsername = status?.telegramBot.running ? status.telegramBot.username : null;

  return (
    <div className="space-y-6">
      {/* Public Bot Overview */}
      <section className="bg-slate-900/70 border border-slate-800 rounded-xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <img
              src={BOT_AVATAR_PNG}
              alt="ServerPulsee Bot"
              referrerPolicy="no-referrer"
              className="w-14 h-14 rounded-full object-cover border border-sky-500/40 shrink-0"
            />
            <div>
              <h1 className="text-xl font-semibold text-slate-100">ServerPulsee Bot</h1>
              <p className="text-sm text-slate-400 mt-1">
                {botUsername
                  ? `Узнавайте статус игроков, серверы Rust и получайте уведомления прямо в Telegram (@${botUsername}).`
                  : 'Проверяйте игроков, серверы Rust и команды бота прямо в веб-консоли ниже.'}
              </p>
            </div>
          </div>

          {botUsername && (
            <a
              href={`https://t.me/${encodeURIComponent(botUsername)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <span>Открыть @{botUsername}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Interactive Telegram Console */}
        <section className="lg:col-span-8 bg-slate-900/70 border border-slate-800 rounded-xl flex flex-col overflow-hidden min-h-[520px]">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-medium text-slate-200">
              <Terminal className="w-4 h-4 text-sky-400" />
              <span>Онлайн-чат с ботом</span>
            </div>
            <span className="text-xs text-slate-500">ServerPulsee Bot</span>
          </div>

          <div className="flex-1 p-5 space-y-4 overflow-y-auto max-h-[460px] bg-slate-950/60">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-xl px-4 py-3 text-sm leading-relaxed border ${
                    msg.sender === 'user'
                      ? 'bg-sky-600/20 border-sky-500/40 text-slate-100'
                      : 'bg-slate-900 border-slate-800 text-slate-300'
                  }`}
                >
                  <div className="break-words">{renderSafeTelegramHtml(msg.text)}</div>
                  <div className="mt-1.5 text-[11px] font-mono text-slate-500 text-right">
                    {msg.timestamp}
                  </div>
                </div>
              </div>
            ))}
            {sending && (
              <div className="flex justify-start">
                <div className="bg-slate-900 border border-slate-800 rounded-xl px-4 py-2.5 text-xs text-slate-400">
                  Бот проверяет серверы...
                </div>
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendCommand(input);
            }}
            className="p-3.5 border-t border-slate-800 bg-slate-900/90 flex items-center gap-2.5"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Напишите команду (/find ник, /server ip:port, /rustservers)..."
              className="flex-1 h-10 px-3.5 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="h-10 px-4 bg-sky-600 hover:bg-sky-500 disabled:bg-slate-800 disabled:text-slate-500 text-white text-sm font-medium rounded-lg inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Send className="w-4 h-4" />
              <span>Отправить</span>
            </button>
          </form>
        </section>

        {/* Quick Commands Reference */}
        <aside className="lg:col-span-4 bg-slate-900/70 border border-slate-800 rounded-xl p-5 flex flex-col justify-between space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Быстрые команды бота</h2>
            <p className="text-xs text-slate-400 mt-1">
              Нажмите на любую команду, чтобы проверить её работу:
            </p>
            <div className="mt-4 space-y-2">
              {BOT_COMMANDS.map((item) => (
                <button
                  key={item.cmd}
                  type="button"
                  onClick={() => void sendCommand(item.cmd)}
                  className="w-full text-left p-3 rounded-lg bg-slate-950/70 hover:bg-slate-800/70 border border-slate-800 transition-colors cursor-pointer"
                >
                  <div className="font-mono text-xs text-sky-400 truncate">{item.cmd}</div>
                  <div className="text-xs text-slate-400 mt-0.5">{item.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-800 text-xs text-slate-400 space-y-1.5">
            <div className="font-medium text-slate-200">Уведомления о входе игрока</div>
            <p>
              Привяжите Telegram во вкладке «Аккаунт» с помощью команды{' '}
              <code className="text-sky-300 font-mono">/link</code>, чтобы получать оповещения,
              когда нужный игрок зайдёт на сервер.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
