import React from 'react';
import { Activity, Disc3, Mic, Radio, ShieldAlert, Sparkles, Trophy, Wind } from 'lucide-react';
import { EyeMood } from '../types';

export type SolVisualGesture = 'wave' | 'wink' | 'sleep' | 'alert' | 'idle' | 'happy';

interface SolStatusVisualProps {
  mood?: EyeMood;
  gesture?: SolVisualGesture;
  isSpeaking?: boolean;
  isListening?: boolean;
  isThinking?: boolean;
  size?: 'sm' | 'md' | 'lg';
  glowColor?: 'blue' | 'silver' | 'red';
  label?: string;
  onClick?: () => void;
  className?: string;
}

export const SolStatusVisual: React.FC<SolStatusVisualProps> = ({
  mood = 'normal',
  gesture,
  isSpeaking = false,
  isListening = false,
  isThinking = false,
  size = 'md',
  glowColor = 'silver',
  label,
  onClick,
  className = '',
}) => {
  const isAlert = gesture === 'alert' || mood === 'alert' || glowColor === 'red';
  const isMeditate = gesture === 'sleep' || mood === 'meditate' || mood === 'sleepy';
  const isDance = mood === 'dance';
  const isWin = mood === 'win';
  const isActiveVoice = isSpeaking || isListening || isThinking;

  const boxSize =
    size === 'sm'
      ? 'w-20 h-20'
      : size === 'lg'
      ? 'w-40 h-40 sm:w-44 sm:h-44'
      : 'w-28 h-28 sm:w-32 sm:h-32';

  const coreSize =
    size === 'sm'
      ? 'w-12 h-12'
      : size === 'lg'
      ? 'w-24 h-24 sm:w-28 sm:h-28'
      : 'w-16 h-16 sm:w-20 sm:h-20';

  const iconSize = size === 'sm' ? 'w-5 h-5' : size === 'lg' ? 'w-9 h-9' : 'w-6 h-6';

  const statusText =
    label ||
    (isAlert
      ? 'ALERT'
      : isThinking
      ? 'THINKING'
      : isListening
      ? 'LISTENING'
      : isSpeaking
      ? 'SPEAKING'
      : isMeditate
      ? 'CALM'
      : isDance
      ? 'RHYTHM'
      : isWin
      ? 'VICTORY'
      : 'SOL');

  const ringBorder = isAlert
    ? 'border-red-500/60 shadow-[0_0_28px_rgba(239,68,68,0.35)]'
    : isListening
    ? 'border-emerald-400/60 shadow-[0_0_28px_rgba(52,211,153,0.28)]'
    : isSpeaking || isDance
    ? 'border-white/55 shadow-[0_0_28px_rgba(255,255,255,0.22)]'
    : 'border-white/25 shadow-[0_0_22px_rgba(255,255,255,0.12)]';

  const outerRingClass = isAlert
    ? 'border-red-500/35 animate-ping'
    : isActiveVoice || isDance
    ? 'border-white/20 animate-pulse'
    : 'border-white/10';

  return (
    <div
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      className={`relative flex flex-col items-center justify-center select-none ${
        onClick ? 'cursor-pointer active:scale-95 transition-transform' : ''
      } ${className}`}
    >
      <div className={`relative ${boxSize} flex items-center justify-center`}>
        <div className={`absolute inset-1 rounded-full border ${outerRingClass}`} />
        <div className="absolute inset-3.5 rounded-full border border-white/10" />

        <div
          className={`relative ${coreSize} rounded-full bg-neutral-950 border ${ringBorder} flex flex-col items-center justify-center gap-1 transition-all duration-300`}
        >
          {isAlert ? (
            <ShieldAlert className={`${iconSize} text-red-400`} />
          ) : isMeditate ? (
            <Wind className={`${iconSize} text-neutral-200`} />
          ) : isDance ? (
            <Disc3 className={`${iconSize} text-white animate-spin`} style={{ animationDuration: '4s' }} />
          ) : isWin ? (
            <Trophy className={`${iconSize} text-white`} />
          ) : isListening ? (
            <Mic className={`${iconSize} text-emerald-400`} />
          ) : isSpeaking ? (
            <Radio className={`${iconSize} text-white`} />
          ) : isThinking ? (
            <Sparkles className={`${iconSize} text-neutral-200`} />
          ) : (
            <Activity className={`${iconSize} text-white`} />
          )}

          <span
            className={`font-mono font-bold tracking-[0.22em] uppercase ${
              size === 'sm' ? 'text-[8px]' : 'text-[9px]'
            } ${isAlert ? 'text-red-300' : 'text-neutral-300'}`}
          >
            {statusText}
          </span>
        </div>
      </div>
    </div>
  );
};
