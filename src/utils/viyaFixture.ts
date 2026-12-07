import SASjs from '@sasjs/adapter/node'
import { ServerType, Target } from '@sasjs/utils'
import { contextName } from './setConstants'

// Shared by the live fixtures and the offline context-routing regression.
export const createViyaFixtureTarget = (
  targetName: string,
  serverUrl: string | undefined,
  env: NodeJS.ProcessEnv
) =>
  new Target({
    name: targetName,
    serverType: ServerType.SasViya,
    serverUrl,
    appLoc: `/Public/app/cli-tests/${targetName}`,
    contextName,
    serviceConfig: {
      serviceFolders: ['sasjs/testServices', 'sasjs/testJob', 'sasjs/services'],
      initProgram: 'sasjs/testServices/serviceinit.sas',
      termProgram: 'sasjs/testServices/serviceterm.sas',
      macroVars: {}
    },
    jobConfig: {
      jobFolders: ['sasjs/testJob'],
      initProgram: 'sasjs/testServices/serviceinit.sas',
      termProgram: 'sasjs/testServices/serviceterm.sas',
      macroVars: {}
    },
    authConfig: {
      client: env.CLIENT as string,
      secret: env.SECRET as string,
      access_token: env.ACCESS_TOKEN as string,
      refresh_token: env.REFRESH_TOKEN as string
    },
    deployConfig: { deployServicePack: true, deployScripts: [] }
  })

export const createViyaFixtureAdapter = (target: Target, debug = false) =>
  new SASjs({
    serverUrl: target.serverUrl,
    httpsAgentOptions: target.httpsAgentOptions,
    appLoc: target.appLoc,
    serverType: target.serverType,
    contextName: target.contextName,
    ...(debug ? { debug: true } : {})
  })
