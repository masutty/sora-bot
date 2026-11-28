export interface TemplateVars {
    user: string;
    username: string;
    type: string;
    number: number | string;
    channel: string;
    server: string;
}

export const TEMPLATE_VARIABLES = ["{user}", "{username}", "{type}", "{number}", "{channel}", "{server}"] as const;

/** Replaces known `{variable}` tokens in one pass; unknown tokens stay as written and values are never re-expanded. */
export function renderTemplate(template: string, vars: TemplateVars): string {
    return template.replace(/\{(user|username|type|number|channel|server)\}/g, (_, key: keyof TemplateVars) => String(vars[key]));
}
