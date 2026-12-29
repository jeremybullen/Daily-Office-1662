import { useState } from 'react';
import { ChevronDown, Sun, Moon, Volume2, Info } from 'lucide-react';
import { useScrollDirection } from '../hooks/useScrollDirection';
import { getLiturgicalWeek } from '../utils/lectionary';
import { OfficeType, AppSettings, Theme } from '../types';
import { CalendarPicker } from './CalendarPicker';
import { AnimatePresence, motion } from 'motion/react';

interface HeaderProps {
  office: OfficeType;
  setOffice: (o: OfficeType) => void;
  settings: AppSettings;
  updateSettings: (newSettings: Partial<AppSettings>) => void;
  selectedDate: Date;
  onSelectDate: (d: Date) => void;
  completedData: Record<string, { morning?: boolean, evening?: boolean }>;
  theme: Theme;
  toggleTheme: () => void;
  onOpenAbout?: () => void;
  onToggleAudio?: () => void;
  onPlaySpoken?: () => void;
  onPlayMusic?: () => void;
  audioMode?: 'spoken' | 'music';
  isAudioPlaying?: boolean;
  isAudioOpen?: boolean;
}

export function Header({ 
  office, 
  setOffice, 
  settings, 
  updateSettings, 
  selectedDate, 
  onSelectDate, 
  completedData,
  theme,
  toggleTheme,
  onOpenAbout,
  onToggleAudio,
  onPlaySpoken,
  onPlayMusic,
  audioMode = 'spoken',
  isAudioPlaying,
  isAudioOpen
}: HeaderProps) {
  const { scrollDirection, isAtTop } = useScrollDirection();
  const [calendarOpen, setCalendarOpen] = useState(false);
  const isHidden = scrollDirection === 'down' && !isAtTop && !calendarOpen;

  const displayDate = selectedDate.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
  const shortDisplayDate = selectedDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const officeLength = settings.officeLength === 'full' ? 'full' : 'short';
  const litWeek = getLiturgicalWeek(selectedDate);

  return (
    <>
      <header 
        className={`fixed top-0 w-full z-40 transition-transform duration-500 ease-in-out glass-header ${isHidden ? '-translate-y-full' : 'translate-y-0'}`}
      >
        <div className="max-w-[900px] mx-auto px-2.5 sm:px-6 h-16 flex items-center justify-between gap-1.5 sm:gap-2">
          <div className="relative min-w-0">
            <div 
              className="truncate pr-1 sm:pr-2 cursor-pointer flex items-center gap-1 sm:gap-2 select-none group"
              onClick={() => setCalendarOpen(!calendarOpen)}
            >
              <span className="font-semibold text-sm sm:text-base md:text-lg leading-tight truncate group-hover:opacity-80 transition-opacity">
                <span className="sm:hidden">{shortDisplayDate}</span>
                <span className="hidden sm:inline">{displayDate}</span>
              </span>
              <ChevronDown size={14} className={`transition-transform duration-300 opacity-70 group-hover:opacity-100 shrink-0 ${calendarOpen ? 'rotate-180' : ''}`} />
            </div>
            
            <AnimatePresence>
              {calendarOpen && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.2 }}
                  className="absolute top-full left-0 mt-2 z-50"
                >
                  <CalendarPicker 
                    selectedDate={selectedDate} 
                    onSelectDate={onSelectDate} 
                    completedData={completedData} 
                    onClose={() => setCalendarOpen(false)} 
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          
          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            {/* Morning / Evening Switcher */}
            <div className="flex items-center bg-black/5 dark:bg-white/10 rounded-full p-0.5 text-[11px] sm:text-xs">
              <button 
                type="button"
                onClick={() => setOffice('morning')}
                className={`px-1.5 sm:px-3 h-7 flex items-center justify-center rounded-full font-medium tracking-wide transition-all cursor-pointer ${
                  office === 'morning' 
                    ? 'bg-white dark:bg-slate-800 text-[var(--text-color)] shadow-xs font-semibold' 
                    : 'opacity-65 hover:opacity-100'
                }`}
                title="Morning Prayer"
              >
                Morning
              </button>
              <button 
                type="button"
                onClick={() => setOffice('evening')}
                className={`px-1.5 sm:px-3 h-7 flex items-center justify-center rounded-full font-medium tracking-wide transition-all cursor-pointer ${
                  office === 'evening' 
                    ? 'bg-white dark:bg-slate-800 text-[var(--text-color)] shadow-xs font-semibold' 
                    : 'opacity-65 hover:opacity-100'
                }`}
                title="Evening Prayer"
              >
                Evening
              </button>
            </div>

            {/* Short / Full Mode Switcher */}
            <div
              role="group"
              aria-label="Office length"
              className="flex items-center bg-black/5 dark:bg-white/10 rounded-full p-0.5 text-[11px] sm:text-xs"
            >
              <button
                type="button"
                onClick={() => updateSettings({ officeLength: 'short' })}
                aria-pressed={officeLength === 'short'}
                title="Short Office"
                className={`px-1.5 sm:px-2.5 h-7 flex items-center justify-center rounded-full font-medium tracking-wide transition-all cursor-pointer ${
                  officeLength === 'short'
                    ? 'bg-white dark:bg-slate-800 text-[var(--text-color)] shadow-xs font-semibold'
                    : 'opacity-65 hover:opacity-100'
                }`}
              >
                Short
              </button>
              <button
                type="button"
                onClick={() => updateSettings({ officeLength: 'full' })}
                aria-pressed={officeLength === 'full'}
                title="Full Office"
                className={`px-1.5 sm:px-2.5 h-7 flex items-center justify-center rounded-full font-medium tracking-wide transition-all cursor-pointer ${
                  officeLength === 'full'
                    ? 'bg-white dark:bg-slate-800 text-[var(--text-color)] shadow-xs font-semibold'
                    : 'opacity-65 hover:opacity-100'
                }`}
              >
                Full
              </button>
            </div>

            {/* Dark / Light Mode Switcher */}
            <button 
              type="button"
              onClick={toggleTheme} 
              aria-label={theme === 'dark' ? "Switch to light mode" : "Switch to dark mode"}
              title={theme === 'dark' ? "Switch to light mode" : "Switch to dark mode"}
              className="w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/20 transition-colors opacity-85 hover:opacity-100 cursor-pointer"
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>

            {/* Audio Service Trigger */}
            {onToggleAudio && (
              <button
                type="button"
                onClick={onToggleAudio}
                aria-label={isAudioPlaying ? "Pause reading" : "Listen to Office"}
                title={isAudioPlaying ? "Pause reading" : "Listen to Office"}
                className={`h-7 w-7 sm:h-8 sm:w-auto sm:px-3 rounded-full flex items-center justify-center gap-1.5 transition-all text-xs font-medium tracking-wide border cursor-pointer ${
                  isAudioPlaying || isAudioOpen
                    ? 'bg-amber-600/15 dark:bg-amber-400/20 text-amber-900 dark:text-amber-200 border-amber-600/30 shadow-xs'
                    : 'bg-black/5 dark:bg-white/10 border-transparent hover:bg-black/10 dark:hover:bg-white/20'
                }`}
              >
                <Volume2 size={14} className={isAudioPlaying ? 'animate-pulse text-amber-600 dark:text-amber-400' : 'opacity-80'} />
                <span className="hidden sm:inline">{isAudioPlaying ? 'Playing' : 'Listen'}</span>
              </button>
            )}

            {/* About / Info Button */}
            {onOpenAbout && (
              <button
                type="button"
                onClick={onOpenAbout}
                aria-label="About"
                title="About"
                className="w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/20 transition-colors opacity-85 hover:opacity-100 cursor-pointer"
              >
                <Info size={15} />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Backdrop */}
      <AnimatePresence>
        {calendarOpen && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-30 bg-black/20 dark:bg-black/40 backdrop-blur-sm"
            onClick={() => setCalendarOpen(false)}
          />
        )}
      </AnimatePresence>
    </>
  );
}
