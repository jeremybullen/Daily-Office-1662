export type OfficeType = 'morning' | 'evening';
export type OfficeLength = 'short' | 'full';
export type Translation = 'ESV';
export type Theme = 'light' | 'dark';

export interface AppSettings {
  officeLength?: OfficeLength;
}

export type CompletedData = Record<string, { morning?: boolean, evening?: boolean }>;
