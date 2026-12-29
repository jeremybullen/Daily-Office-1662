import { useState, useEffect, useCallback, useRef } from 'react';
import { Header } from './components/Header';
import { Liturgy } from './components/Liturgy';
import { AboutModal } from './components/AboutModal';
import { useLocalStorage } from './hooks/useLocalStorage';
import { getCurrentOfficeType } from './utils/liturgyHelpers';
import { AppSettings, OfficeType, CompletedData, Theme } from './types';

const getInitialTheme = (): Theme => {
  if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
};

export default function App() {
  const [settings, setSettings] = useLocalStorage<AppSettings>('bcp-settings', {});
  
  const [theme, setTheme] = useLocalStorage<Theme>('bcp-theme', getInitialTheme());
  const [currentOffice, setCurrentOffice] = useState<OfficeType>(getCurrentOfficeType());
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [completedData, setCompletedData] = useLocalStorage<CompletedData>('bcp-completed', {});
  const [aboutOpen, setAboutOpen] = useState(false);

  const audioControllerRef = useRef<{ toggle: () => void }>({ toggle: () => {} });
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [isAudioOpen, setIsAudioOpen] = useState(false);

  const handleAudioStatusChange = useCallback((playing: boolean, open: boolean) => {
    setIsAudioPlaying(playing);
    setIsAudioOpen(open);
  }, []);

  // Apply theme class to document element
  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  };

  const updateSettings = (newSettings: Partial<AppSettings>) => {
    setSettings(prev => ({ ...prev, ...newSettings }));
  };

  const toggleCompleted = () => {
    const dateKey = `${selectedDate.getFullYear()}-${String(selectedDate.getMonth() + 1).padStart(2, '0')}-${String(selectedDate.getDate()).padStart(2, '0')}`;
    setCompletedData(prev => {
      const dayData = prev[dateKey] || {};
      return {
        ...prev,
        [dateKey]: {
          ...dayData,
          [currentOffice]: !dayData[currentOffice]
        }
      };
    });
  };

  const markCompleted = useCallback(() => {
    const dateKey = `${selectedDate.getFullYear()}-${String(selectedDate.getMonth() + 1).padStart(2, '0')}-${String(selectedDate.getDate()).padStart(2, '0')}`;
    setCompletedData(prev => {
      const dayData = prev[dateKey] || {};
      if (dayData[currentOffice]) return prev;
      return {
        ...prev,
        [dateKey]: {
          ...dayData,
          [currentOffice]: true
        }
      };
    });
  }, [selectedDate, currentOffice, setCompletedData]);

  return (
    <div className="min-h-screen text-base leading-normal">
      <Header 
        office={currentOffice}
        setOffice={setCurrentOffice}
        settings={settings}
        updateSettings={updateSettings}
        selectedDate={selectedDate}
        onSelectDate={setSelectedDate}
        completedData={completedData}
        theme={theme}
        toggleTheme={toggleTheme}
        onOpenAbout={() => setAboutOpen(true)}
        onToggleAudio={() => audioControllerRef.current.toggle()}
        isAudioPlaying={isAudioPlaying}
        isAudioOpen={isAudioOpen}
      />
      
      <Liturgy 
        office={currentOffice} 
        translation="ESV" 
        selectedDate={selectedDate}
        completedData={completedData}
        onToggleCompleted={toggleCompleted}
        onMarkCompleted={markCompleted}
        settings={settings}
        updateSettings={updateSettings}
        onAudioStatusChange={handleAudioStatusChange}
        audioControllerRef={audioControllerRef}
      />

      <AboutModal 
        isOpen={aboutOpen} 
        onClose={() => setAboutOpen(false)} 
      />
    </div>
  );
}


