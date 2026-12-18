import { find } from 'linkifyjs';

export function extractDomains(message: string): string[] {
    const domains = new Set<string>();

    function addDomain(href: string): boolean {
        try {
            const hostname = new URL(href).hostname.toLowerCase().replace(/\.+$/, '');
            if (!hostname) return false;
            domains.add(hostname);
            return true;
        } catch {
            return false;
        }
    }

    for (const match of find(message, 'url', { defaultProtocol: 'https' })) {
        addDomain(match.href);
    }

    // Also catch explicit URLs the link recognizer can miss, such as IPv6 URLs.
    const explicit = message.match(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi) ?? [];
    for (const candidate of explicit) {
        const cleaned = candidate.replace(/[),.!?;:}]+$/g, '');
        if (!addDomain(cleaned)) addDomain(cleaned.replace(/\]+$/, ''));
    }

    return [...domains];
}