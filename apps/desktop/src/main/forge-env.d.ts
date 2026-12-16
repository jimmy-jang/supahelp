/// <reference types="@electron-forge/plugin-vite/forge-vite-env" />

declare module '*?inline' {
  const data: string;
  export default data;
}

declare const __SUPAHELP_INDIVIDUAL_BILLING__: boolean;
declare const __SUPAHELP_ACCOUNT_CONFIG__: {
  clientId: string;
  apiBaseUrl: string;
};

declare const __SUPAHELP_UPDATE_FEED__: string;

declare const __SUPAHELP_AUTO_RUN__: boolean;
declare const __SUPAHELP_DEV_SLACK_SELF_INTAKE__: boolean;

declare const __SUPAHELP_OAUTH_CONFIG__: {
  googleClientId: string;
  googleClientSecret: string;
  gmailClientId: string;
  gmailClientSecret: string;
  outlookClientId: string;
  githubClientId: string;
  slackClientId: string;
  slackCallbackOrigin: string;
  teamsClientId: string;
  salesforceClientId: string;
  zendeskClientId: string;
};
