import { useState, useEffect, ReactNode } from 'react';
import { Translation } from '../types';
import { Section } from './Section';
import { GloriaPatri } from './LiturgicalTypography';
import { fetchPassages } from '../lib/bible-api';

interface Passage {
    reference: string;
    text: string;
}

interface BibleReadingProps {
    key?: string | number;
    id?: string;
    title: string;
    rubric?: ReactNode;
    metadata?: ReactNode;
    headerPrefix?: ReactNode;
    passage: string;
    translation: Translation;
    className?: string;
    onTitleClick?: () => void;
    embedded?: boolean;
    showGloriaPatri?: boolean;
}

export function BibleReading({ id, title, rubric, metadata, headerPrefix, passage, translation, className = '', onTitleClick, embedded = false, showGloriaPatri = true }: BibleReadingProps) {
    const [passages, setPassages] = useState<Passage[]>([]);
    const [loading, setLoading] = useState<boolean>(true);
    const [error, setError] = useState<string | null>(null);
    const [retryCount, setRetryCount] = useState<number>(0);

    useEffect(() => {
        let isMounted = true;

        async function fetchPassage() {
            setLoading(true);
            setError(null);
            try {
                const data = await fetchPassages(passage, translation);
                
                if (isMounted) {
                    setPassages(data || []);
                }
            } catch (err: any) {
                if (isMounted) {
                    setError(err.message);
                }
            } finally {
                if (isMounted) {
                    setLoading(false);
                }
            }
        }

        if (passage) {
            fetchPassage();
        }

        return () => {
            isMounted = false;
        };
    }, [passage, translation, retryCount]);

    const content = (
        loading ? (
            <div className="flex items-center py-4">
                <div className="animate-pulse flex space-x-2 opacity-50">
                    <div className="w-1.5 h-1.5 bg-[var(--text-color)] rounded-full"></div>
                    <div className="w-1.5 h-1.5 bg-[var(--text-color)] rounded-full"></div>
                    <div className="w-1.5 h-1.5 bg-[var(--text-color)] rounded-full"></div>
                </div>
            </div>
        ) : error ? (
            <div>
                <p className="text-red-500 font-semibold mb-2">Error loading reading:</p>
                <p className="opacity-80 mb-3">{error}</p>
                <button
                    type="button"
                    onClick={() => setRetryCount(c => c + 1)}
                    className="px-4 py-1.5 text-sm font-medium rounded-full bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/20 border border-black/10 dark:border-white/10 transition-colors cursor-pointer"
                >
                    Retry
                </button>
            </div>
        ) : (
            <div className="space-y-8">
                {passages.map((p, i) => (
                    <div key={i}>
                        {passages.length > 1 && (
                            <h4 className="font-bold text-lg mb-4 opacity-70">{p.reference}</h4>
                        )}
                        <div className="leading-normal scripture-text">
                            <span dangerouslySetInnerHTML={{ __html: p.text }} />
                        </div>
                        {showGloriaPatri && (title === "The Psalms of the Day" || title.startsWith("Psalm")) && (
                            <GloriaPatri className="mt-6" />
                        )}
                    </div>
                ))}
            </div>
        )
    );

    if (embedded) {
        return (
            <div id={id} className={`scroll-mt-24 ${className}`}>
                {title && (
                    <div className="pb-1.5 mb-3 border-b border-black/10 dark:border-white/10">
                        <h4 className="font-semibold text-xs md:text-sm uppercase tracking-widest opacity-80">
                            {title}
                        </h4>
                    </div>
                )}
                {content}
            </div>
        );
    }

    return (
        <Section id={id} className={className} title={title} headerPrefix={headerPrefix} rubric={rubric} metadata={metadata} onTitleClick={onTitleClick}>
            {content}
        </Section>
    );
}
