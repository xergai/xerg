/**
 * Connectors that work by pasting a key: vendors with no third-party OAuth, or whose OAuth needs
 * a partner agreement or a registration Xerg hasn't done yet. Safe to import in the browser: just
 * the form and the instructions. The code that reads each account is server-only (key-inventories.ts).
 */
export interface KeyField {
  name: string;
  label: string;
  secret?: boolean;
  placeholder?: string;
  /** A fixed list (a region or site). The first option is the default. */
  options?: readonly (readonly [value: string, label: string])[];
  /** Can be left empty. */
  optional?: boolean;
  /** Only asked for (and only required) when another field has this value, e.g. a sign-in method. */
  showWhen?: { field: string; value: string };
}

export interface KeySpec {
  /** Catalog tool id. */
  id: string;
  label: string;
  fields: KeyField[];
  /** Steps shown above the form. A [text, url] pair renders as a link. */
  steps: (string | readonly [string, string])[];
  /** Different steps per value of the first option field (e.g. per sign-in method). */
  stepsFor?: Record<string, (string | readonly [string, string])[]>;
  /** What the key can do, said plainly. */
  note: string;
}

const key = (label: string, placeholder?: string): KeyField => ({ name: "key", label, secret: true, placeholder });

export const KEY_SPECS: Record<string, KeySpec> = {
  cloudflare: {
    id: "cloudflare",
    label: "Cloudflare",
    fields: [{ name: "token", label: "API token", secret: true }],
    steps: [
      ["Open Cloudflare API tokens", "https://dash.cloudflare.com/profile/api-tokens"],
      "Tap Create Token and use the Read all resources template, then Continue and Create.",
      "Copy the token and paste it here.",
    ],
    note: "Read-only. Xerg lists zones, Workers, Pages, databases and buckets. It reads your DNS records and keeps only the name and target of CNAME and MX records that point at another service. It never changes anything.",
  },
  vercel: {
    id: "vercel",
    label: "Vercel",
    fields: [key("Access token")],
    steps: [
      ["Open Vercel tokens", "https://vercel.com/account/settings/tokens"],
      "Create a token, set Scope to your team and pick an expiry.",
      "Copy the token and paste it here.",
    ],
    note: "Vercel integration access follows the permissions approved at installation. Personal access tokens can also allow changes in the selected team. Xerg reads teams and projects, plus deployment routing for domains you configure in Settings → Integrations. It never changes Vercel resources. If rollout information is unavailable, production observations remain limited and traffic percentages are unknown.",
  },
  supabase: {
    id: "supabase",
    label: "Supabase",
    fields: [key("Access token", "sbp_…")],
    steps: [
      ["Open Supabase access tokens", "https://supabase.com/dashboard/account/tokens"],
      "Generate a new token. If it offers permissions, give it Read access to the organizations you want scanned.",
      "Copy the token and paste it here.",
    ],
    note: "Xerg lists organizations and projects with their region and status. It never reads data, keys or passwords.",
  },
  neon: {
    id: "neon",
    label: "Neon",
    fields: [key("API key")],
    steps: [
      ["Open Neon account settings", "https://console.neon.tech/app/settings/api-keys"],
      "Create a personal API key. For least access, create it as an org member with the Viewer role.",
      "Copy the key and paste it here.",
    ],
    note: "Neon has no read-only key, so it has the access of the person who made it. Xerg only lists projects and their region.",
  },
  mongodb: {
    id: "mongodb",
    label: "MongoDB Atlas",
    fields: [
      { name: "clientId", label: "Client ID", placeholder: "mdb_sa_id_…" },
      { name: "clientSecret", label: "Client secret", secret: true, placeholder: "mdb_sa_sk_…" },
    ],
    steps: [
      ["Open Atlas", "https://cloud.mongodb.com"],
      "As an org owner, go to Organization → Identity & Access → Applications → Service Accounts and create one.",
      "Give it the Organization Read Only role. Copy the client ID and secret and paste them here.",
      "If your org requires an IP access list for the Admin API, Xerg can't connect yet.",
    ],
    note: "Read-only. Xerg lists projects and clusters with their provider and region. It never connects to a database.",
  },
  upstash: {
    id: "upstash",
    label: "Upstash",
    fields: [{ name: "email", label: "Account email", placeholder: "you@company.com" }, key("API key")],
    steps: [
      ["Open the Upstash console", "https://console.upstash.com/account/api"],
      "Create an API key with Read Only permission and an expiry.",
      "Paste it here with the email you sign in to Upstash with.",
      "Accounts created through Vercel or Fly can't make API keys yet.",
    ],
    note: "Read-only. Xerg lists Redis databases and vector indexes. It drops any connection tokens Upstash returns.",
  },
  stripe: {
    id: "stripe",
    label: "Stripe",
    fields: [key("Restricted key", "rk_live_…")],
    steps: [
      ["Open Stripe API keys", "https://dashboard.stripe.com/apikeys"],
      "Create a restricted key. Set Products, Subscriptions and Webhook Endpoints to Read, and leave the rest at None.",
      "Copy the key and paste it here.",
    ],
    note: "Read-only on what you allowed. Xerg counts products and active subscriptions and lists webhook endpoints. It never stores customer details.",
  },
  sentry: {
    id: "sentry",
    label: "Sentry",
    fields: [key("Auth token", "sntryu_…")],
    steps: [
      ["Open Sentry auth tokens", "https://sentry.io/settings/account/api/auth-tokens/"],
      "Create a personal token with only org:read, project:read and team:read.",
      "Copy the token and paste it here.",
    ],
    note: "Read-only. Xerg lists your organizations and projects. It never reads events or issues.",
  },
  datadog: {
    id: "datadog",
    label: "Datadog",
    fields: [
      {
        name: "site",
        label: "Site",
        options: [
          ["datadoghq.com", "US1 (datadoghq.com)"],
          ["us3.datadoghq.com", "US3"],
          ["us5.datadoghq.com", "US5"],
          ["datadoghq.eu", "EU1"],
          ["ap1.datadoghq.com", "AP1"],
          ["ap2.datadoghq.com", "AP2"],
          ["ddog-gov.com", "US1-FED"],
        ],
      },
      { name: "apiKey", label: "API key", secret: true },
      { name: "appKey", label: "Application key", secret: true },
    ],
    steps: [
      ["Open Datadog organization settings", "https://app.datadoghq.com/organization-settings/api-keys"],
      "Copy an API key.",
      "Under Application Keys, create one (ideally on a service account) scoped to monitors_read and dashboards_read.",
      "Pick your site and paste both keys here.",
    ],
    note: "Read-only with the monitors_read and dashboards_read scopes. Xerg lists monitors and their state and counts dashboards.",
  },
  posthog: {
    id: "posthog",
    label: "PostHog",
    fields: [
      {
        name: "region",
        label: "Region",
        options: [
          ["us", "US cloud"],
          ["eu", "EU cloud"],
        ],
      },
      key("Personal API key", "phx_…"),
    ],
    steps: [
      ["Open PostHog personal API keys", "https://us.posthog.com/settings/user-api-keys"],
      "Create a key with Read on User, Organization and Project, and nothing else.",
      "Pick your region and paste the key here.",
    ],
    note: "Read-only. Xerg lists your organizations and projects.",
  },
  linear: {
    id: "linear",
    label: "Linear",
    fields: [key("Personal API key", "lin_api_…")],
    steps: [
      ["Open Linear security settings", "https://linear.app/settings/account/security"],
      "Create a personal API key with Read access.",
      "Copy the key and paste it here.",
    ],
    note: "Read-only. Xerg lists the workspace's teams and the integrations it has turned on.",
  },
  resend: {
    id: "resend",
    label: "Resend",
    fields: [key("API key", "re_…")],
    steps: [
      ["Open Resend API keys", "https://resend.com/api-keys"],
      "Create a key with Full access. Resend's only other option, Sending access, can't list anything.",
      "Copy the key and paste it here.",
    ],
    note: "Resend has no read-only key, so this one could also send email. Xerg only lists domains and their status.",
  },
  clerk: {
    id: "clerk",
    label: "Clerk",
    fields: [key("Secret key", "sk_live_…")],
    steps: [
      ["Open the Clerk dashboard", "https://dashboard.clerk.com"],
      "Pick the app and its production instance, then Configure → API keys.",
      "Copy the secret key and paste it here.",
    ],
    note: "Clerk secret keys have full access to that instance. Xerg only lists domains and counts users.",
  },
  "docker-hub": {
    id: "docker-hub",
    label: "Docker Hub",
    fields: [
      { name: "identifier", label: "Organization or username", placeholder: "acme" },
      { name: "key", label: "Access token", secret: true, placeholder: "dckr_oat_… or dckr_pat_…" },
    ],
    steps: [
      ["Open Docker Hub access tokens", "https://app.docker.com/settings/personal-access-tokens"],
      "Teams and Business: create an organization access token with repository list and read access.",
      "Personal accounts: create a personal access token with Read-only access.",
      "Paste the org name (or your username) and the token here.",
    ],
    note: "Read-only. Xerg lists repositories with their pull counts.",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    fields: [key("Admin key", "sk-admin-…")],
    steps: [
      ["Open OpenAI admin keys", "https://platform.openai.com/settings/organization/admin-keys"],
      "As an org owner, create a new admin key and set Permissions to Read only.",
      "Copy the key and paste it here.",
    ],
    note: "Read-only. Xerg lists your projects and their spend over the last 30 days. It never calls models or changes anything.",
  },
  aws: {
    id: "aws",
    label: "AWS",
    fields: [
      {
        name: "method",
        label: "Sign in with",
        options: [
          ["keys", "Access key for a read-only user"],
          ["role", "Read-only role (recommended)"],
        ],
      },
      {
        name: "roleArn",
        label: "Role ARN",
        placeholder: "arn:aws:iam::123456789012:role/XergReadOnly",
        showWhen: { field: "method", value: "role" },
      },
      { name: "accessKeyId", label: "Access key ID", placeholder: "AKIA…", showWhen: { field: "method", value: "keys" } },
      { name: "secretAccessKey", label: "Secret access key", secret: true, showWhen: { field: "method", value: "keys" } },
    ],
    steps: [],
    stepsFor: {
      keys: [
        ["Open IAM policies in the AWS console", "https://console.aws.amazon.com/iam/home#/policies/create"],
        [
          "Create a policy from the JSON in Xerg's read-only policy",
          "https://app.xerg.ai/aws/xerg-readonly-policy.json",
        ],
        "Create an IAM user (no console access) named xerg-readonly and attach only that policy.",
        "In the user's Security credentials tab, create an access key (third-party service). Paste both parts here.",
      ],
      role: [
        "Open AWS CloudShell in the account you want scanned (the >_ icon at the top of the AWS console).",
        "Paste the command below. It creates a role named XergReadOnly that only Xerg can use, and prints its ARN.",
        "Paste the ARN here. To revoke later, delete the xerg-readonly stack.",
      ],
    },
    note: "Read-only. Xerg can only list and describe resources (functions, databases, buckets, queues, APIs, certificates, DNS zones, secret names) and read 30-day cost totals. It can't read stored data or secret values, or change anything. Listing Lambda functions also returns their environment variables: Xerg drops them without storing them.",
  },
  gcp: {
    id: "gcp",
    label: "Google Cloud",
    fields: [
      { name: "key", label: "Service account key (JSON)", secret: true },
      { name: "scope", label: "Scope", placeholder: "optional: my-project or organizations/123", optional: true },
    ],
    steps: [
      ["Open service accounts in Google Cloud", "https://console.cloud.google.com/iam-admin/serviceaccounts/create"],
      "Create one named xerg-readonly. Give it the Cloud Asset Viewer role (on the project, or on the organization to scan every project).",
      [
        "Turn on the Cloud Asset API in that service account's project",
        "https://console.cloud.google.com/apis/library/cloudasset.googleapis.com",
      ],
      "Open the service account → Keys → Add key → JSON. Paste the whole file here. Leave the scope empty to scan just its own project.",
      ["If your organization blocks key creation, email us", "mailto:hello@xerg.ai"],
    ],
    note: "Read-only. Xerg lists resources (Cloud Run, functions, databases, buckets, clusters, topics, secret names) through Cloud Asset Inventory. It doesn't read data or secret values, and can't change anything.",
  },
  azure: {
    id: "azure",
    label: "Azure",
    fields: [
      { name: "tenantId", label: "Tenant ID", placeholder: "00000000-0000-…" },
      { name: "clientId", label: "App (client) ID", placeholder: "00000000-0000-…" },
      { name: "clientSecret", label: "Client secret", secret: true },
    ],
    steps: [
      ["Open Azure Cloud Shell", "https://shell.azure.com"],
      "Run: az ad sp create-for-rbac --name xerg-readonly --role Reader --scopes /subscriptions/<subscription-id>",
      'Optional, to see spend: az role assignment create --assignee <appId> --role "Cost Management Reader" --scope /subscriptions/<subscription-id>',
      "Paste tenant, appId and password from the output here.",
    ],
    note: "Read-only (the Reader role). Xerg lists resources across the subscriptions the app can see with one Resource Graph query, and 30-day cost if allowed. It can't change anything.",
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    fields: [key("Admin key", "sk-ant-admin01-…")],
    steps: [
      ["Open Claude Console admin keys", "https://platform.claude.com/settings/admin-keys"],
      "As an org admin, create an admin key. A short expiry, like 30 days, is a good idea.",
      "Copy the key and paste it here.",
    ],
    note: "Anthropic admin keys can't be limited to reading, so this key has full admin rights. Xerg only reads workspaces and spend.",
  },
};

/** Vendors that connect with their own sign-in only (no key form), and what that sign-in can read. */
export const SIGN_IN_ONLY: Record<string, { label: string; note: string }> = {
  slack: {
    label: "Slack",
    note: "Read-only. Xerg reads the workspace name and public channel names, and points out alert and ops channels. It never reads messages.",
  },
};

export function keySpec(id: string): KeySpec | null {
  return Object.hasOwn(KEY_SPECS, id) ? KEY_SPECS[id] : null;
}

/** The values a form posts, trimmed and limited to the spec's fields. Options must be one of the listed values. */
export function cleanValues(spec: KeySpec, input: Record<string, unknown> | undefined): Record<string, string> | string {
  const out: Record<string, string> = {};
  for (const f of spec.fields) {
    if (f.showWhen) {
      const ctrl = spec.fields.find((x) => x.name === f.showWhen!.field);
      const given = input?.[f.showWhen.field];
      const current = (typeof given === "string" && given.trim()) || ctrl?.options?.[0][0];
      if (current !== f.showWhen.value) continue;
    }
    const raw = input?.[f.name];
    const v = typeof raw === "string" ? raw.trim() : "";
    if (f.optional && !v) continue;
    if (f.options) {
      const value = v || f.options[0][0];
      if (!f.options.some(([o]) => o === value)) return `Pick a ${f.label.toLowerCase()} from the list.`;
      out[f.name] = value;
    } else {
      if (!v) return `Fill in the ${f.label.toLowerCase()}.`;
      if (v.length > 4096) return `That ${f.label.toLowerCase()} is too long.`;
      out[f.name] = v;
    }
  }
  return out;
}
