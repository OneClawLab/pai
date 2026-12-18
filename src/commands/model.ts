import { getProviders, getModels } from '../pi-ai.js';
import { getOAuthProvider, getOAuthProviders } from '../oauth-provider.js';
import { createInterface } from 'node:readline';
import type { ModelConfigOptions } from '../types.js';
import { PAIError } from '../types.js';
import { ConfigurationManager } from '../config-manager.js';
import { resolveModel, getRegistryModels, validateModelId } from '../lib/model-resolver.js';

/**
 * Coerce a --set value string to its appropriate JS type.
 * Tries JSON.parse for values that look like JSON (arrays, objects, booleans, numbers).
 * Falls back to the raw string for everything else (including API keys, URLs, etc.).
 */
function coerceSetValue(value: string): unknown {
  // Try JSON parse for values that look like JSON structures
  if (
    (value.startsWith('[') && value.endsWith(']')) ||
    (value.startsWith('{') && value.endsWith('}')) ||
    value === 'true' || value === 'false' || value === 'null' ||
    /^-?\d+(\.\d+)?$/.test(value)
  ) {
    try {
      return JSON.parse(value);
    } catch {
      // Not valid JSON, return as string
    }
  }
  return value;
}

/**
 * Handle model list command
 */
export async function handleModelList(options: ModelConfigOptions): Promise<void> {
  const configManager = new ConfigurationManager(options);

  try {
    const config = await configManager.loadConfig();

    // Show config file path (to stderr so it doesn't pollute JSON output)
    if (!options.json) {
      console.log(`Config: ${configManager.getConfigPath()}\n`);
    } else {
      process.stderr.write(`Config: ${configManager.getConfigPath()}\n`);
    }

    if (options.all) {
      // List all supported providers
      const allProviders: string[] = getProviders();
      // Add custom local provider 'dashscope' for Dashscope (阿里百炼) support
      if (!allProviders.includes('dashscope')) allProviders.push('dashscope');
      
      if (options.json) {
        const output = {
          defaultEmbedProvider: config.defaultEmbedProvider ?? null,
          defaultEmbedModel: config.defaultEmbedModel ?? null,
          defaultImageProvider: config.defaultImageProvider ?? null,
          defaultImageModel: config.defaultImageModel ?? null,
          defaultTtsProvider: config.defaultTtsProvider ?? null,
          defaultTtsModel: config.defaultTtsModel ?? null,
          providers: allProviders.map((provider) => {
            const models = getModels(provider as any);
            const configured = config.providers.some((p) => p.name === provider);

            return {
              name: provider,
              provider,
              configured,
              models: models.map((m) => m.id),
            };
          }),
        };

        console.log(JSON.stringify(output, null, 2));
      } else {
        if (config.defaultEmbedProvider || config.defaultEmbedModel) {
          const ep = config.defaultEmbedProvider ?? '(not set)';
          const em = config.defaultEmbedModel ?? '(not set)';
          console.log(`Default Embed: ${ep}/${em}\n`);
        }
        console.log('Available Providers:\n');
        for (const provider of allProviders) {
          const models = getModels(provider as any);
          const configured = config.providers.some((p) => p.name === provider);
          const status = configured ? '✓' : ' ';

          console.log(`[${status}] ${provider}`);
          console.log(`    Models: ${models.length} available`);
          if (models.length > 0 && models.length <= 5) {
            models.forEach((m) => console.log(`      - ${m.id}`));
          }
          console.log();
        }
      }
    } else {
      // List only configured providers
      if (config.providers.length === 0) {
        console.log('No providers configured.');
        console.log('Use "pai model config --add" to add a provider.');
        return;
      }

      if (options.json) {
        const output = {
          defaultProvider: config.defaultProvider ?? null,
          defaultEmbedProvider: config.defaultEmbedProvider ?? null,
          defaultEmbedModel: config.defaultEmbedModel ?? null,
          defaultImageProvider: config.defaultImageProvider ?? null,
          defaultImageModel: config.defaultImageModel ?? null,
          defaultTtsProvider: config.defaultTtsProvider ?? null,
          defaultTtsModel: config.defaultTtsModel ?? null,
          providers: config.providers.map((p) => ({
            name: p.name,
            provider: p.name,
            configured: true,
            models: p.models || [],
            defaultModel: p.defaultModel ?? null,
            contextWindow: p.contextWindow ?? null,
            maxTokens: p.maxTokens ?? null,
            temperature: p.temperature ?? null,
          })),
        };

        console.log(JSON.stringify(output, null, 2));
      } else {
        if (config.defaultEmbedProvider || config.defaultEmbedModel) {
          const ep = config.defaultEmbedProvider ?? '(not set)';
          const em = config.defaultEmbedModel ?? '(not set)';
          console.log(`Default Embed: ${ep}/${em}\n`);
        }
        console.log('Configured Providers:\n');
        for (const provider of config.providers) {
          console.log(`✓ ${provider.name}`);
          if (provider.defaultModel) {
            console.log(`    Default: ${provider.defaultModel}`);
          }
          if (provider.models && provider.models.length > 0) {
            console.log(`    Models: ${provider.models.join(', ')}`);
          }
          console.log();
        }
      }
    }
  } catch (error) {
    if (error instanceof PAIError) {
      console.error(`Error: ${error.message}`);
      process.exit(error.exitCode);
    } else {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }
  }
}

/**
 * Handle model config command
 */
export async function handleModelConfig(options: ModelConfigOptions): Promise<void> {
  const configManager = new ConfigurationManager(options);

  try {
    // Show config file path
    process.stderr.write(`Config: ${configManager.getConfigPath()}\n`);

    if (options.show) {
      // Show a single provider's config
      if (!options.name) {
        throw new PAIError('Provider name is required', 1, {
          message: 'Use --name <provider-name>',
        });
      }

      const provider = await configManager.getProvider(options.name);

      // Mask sensitive fields
      const masked: Record<string, any> = { ...provider };
      if (masked.apiKey) masked.apiKey = '***';
      if (masked.oauth) {
        masked.oauth = {
          ...masked.oauth,
          refresh: '***',
          access: '***',
        };
      }

      if (options.json) {
        console.log(JSON.stringify(masked, null, 2));
      } else {
        console.log(`\nProvider: ${provider.name}`);
        for (const [key, value] of Object.entries(masked)) {
          if (key === 'name') continue;
          if (typeof value === 'object' && value !== null) {
            console.log(`  ${key}: ${JSON.stringify(value)}`);
          } else {
            console.log(`  ${key}: ${value}`);
          }
        }
      }
    } else if (options.add) {
      // Add or update provider
      if (!options.name) {
        throw new PAIError('Provider name is required', 1, {
          message: 'Use --name <provider-name>',
        });
      }

      if (!options.provider) {
        throw new PAIError('Provider type is required', 1, {
          message: 'Use --provider <provider-type>',
        });
      }

      // Validate provider is supported
      const supportedProviders: string[] = getProviders();
      // 加入不使用 pi-ai 模型目录的媒体 provider
      for (const provider of ['dashscope', 'volcengine-tts'])
        if (!supportedProviders.includes(provider))
          supportedProviders.push(provider);
      if (!supportedProviders.includes(options.provider as any)) {
        throw new PAIError(
          `Unsupported provider: ${options.provider}`,
          1,
          {
            message: `Supported providers: ${supportedProviders.join(', ')}`,
          }
        );
      }

      const providerConfig: any = {
        name: options.name,
      };

      // Known configuration keys
      const knownKeys = new Set([
        'apiKey', 'defaultModel', 'models', 'temperature', 'maxTokens',
        'api', 'baseUrl', 'reasoning', 'input', 'contextWindow',
        'providerOptions',
      ]);

      // Parse --set options
      if (options.set && options.set.length > 0) {
        for (const setting of options.set) {
          const eqIndex = setting.indexOf('=');
          if (eqIndex < 1) {
            throw new PAIError(
              `Invalid --set format: ${setting}`,
              1,
              { message: 'Use --set key=value' }
            );
          }
          const key = setting.substring(0, eqIndex);
          const value = setting.substring(eqIndex + 1);

          // Warn on unknown keys (but still allow them for extensibility)
          const topKey = key.split('.')[0]!;
          if (!knownKeys.has(topKey)) {
            console.error(`Warning: unknown key "${key}". Known keys: ${[...knownKeys].join(', ')}`);
          }

          // Support nested keys like providerOptions.azureApiVersion
          if (key.includes('.')) {
            const parts = key.split('.');
            let target = providerConfig;
            for (let i = 0; i < parts.length - 1; i++) {
              const part = parts[i]!;
              if (!target[part] || typeof target[part] !== 'object') {
                target[part] = {};
              }
              target = target[part];
            }
            target[parts[parts.length - 1]!] = coerceSetValue(value);
          } else {
            providerConfig[key] = coerceSetValue(value);
          }
        }
      }

      await configManager.addProvider(providerConfig);

      // Set as default provider if --default flag is provided
      if (options.default) {
        await configManager.setDefaultProvider(options.name);
      }

      console.log(`Provider "${options.name}" configured successfully.`);
    } else if (options.update) {
      // Update existing provider fields
      if (!options.name) {
        throw new PAIError('Provider name is required', 1, {
          message: 'Use --name <provider-name>',
        });
      }

      if (!options.set || options.set.length === 0) {
        throw new PAIError('No fields to update', 1, {
          message: 'Use --set key=value to specify fields to update',
        });
      }

      // Known configuration keys
      const knownKeys = new Set([
        'apiKey', 'defaultModel', 'models', 'temperature', 'maxTokens',
        'api', 'baseUrl', 'reasoning', 'input', 'contextWindow',
        'providerOptions',
      ]);

      const updates: Record<string, any> = {};

      for (const setting of options.set) {
        const eqIndex = setting.indexOf('=');
        if (eqIndex < 1) {
          throw new PAIError(
            `Invalid --set format: ${setting}`,
            1,
            { message: 'Use --set key=value' }
          );
        }
        const key = setting.substring(0, eqIndex);
        const value = setting.substring(eqIndex + 1);

        const topKey = key.split('.')[0]!;
        if (!knownKeys.has(topKey)) {
          console.error(`Warning: unknown key "${key}". Known keys: ${[...knownKeys].join(', ')}`);
        }

        if (key.includes('.')) {
          const parts = key.split('.');
          let target = updates;
          for (let i = 0; i < parts.length - 1; i++) {
            const part = parts[i]!;
            if (!target[part] || typeof target[part] !== 'object') {
              target[part] = {};
            }
            target = target[part];
          }
          target[parts[parts.length - 1]!] = coerceSetValue(value);
        } else {
          updates[key] = coerceSetValue(value);
        }
      }

      await configManager.updateProvider(options.name, updates);

      // Set as default provider if --default flag is provided
      if (options.default) {
        await configManager.setDefaultProvider(options.name);
      }

      console.log(`Provider "${options.name}" updated successfully.`);
    } else if (options.delete) {
      // Delete provider
      if (!options.name) {
        throw new PAIError('Provider name is required', 1, {
          message: 'Use --name <provider-name>',
        });
      }

      await configManager.deleteProvider(options.name);

      console.log(`Provider "${options.name}" deleted successfully.`);
    } else {
      throw new PAIError('No action specified', 1, {
        message: 'Use --add, --update, --delete, or --show',
      });
    }
  } catch (error) {
    if (error instanceof PAIError) {
      console.error(`Error: ${error.message}`);
      if (error.context) {
        console.error(`Context: ${JSON.stringify(error.context)}`);
      }
      process.exit(error.exitCode);
    } else {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }
  }
}


/**
 * Handle model default command — view or set the default provider and embed settings
 */
export async function handleModelDefault(options: ModelConfigOptions): Promise<void> {
  const configManager = new ConfigurationManager(options);

  try {
    const hasSetEmbed = options.embedProvider || options.embedModel;
    const hasSetImage = options.imageProvider || options.imageModel;
    const hasSetTts = options.ttsProvider || options.ttsModel;

    if (options.name || hasSetEmbed || hasSetImage || hasSetTts) {
      // Set default provider and/or embed/image settings
      if (options.name) {
        await configManager.setDefaultProvider(options.name);
      }
      if (hasSetEmbed) {
        await configManager.setDefaultEmbed(options.embedProvider, options.embedModel);
      }
      if (hasSetImage) {
        await configManager.setDefaultImage(options.imageProvider, options.imageModel);
      }
      if (hasSetTts) {
        await configManager.setDefaultTts(options.ttsProvider, options.ttsModel);
      }

      const parts: string[] = [];
      if (options.name) parts.push(`Default provider set to "${options.name}".`);
      if (options.embedProvider) parts.push(`Default embed provider set to "${options.embedProvider}".`);
      if (options.embedModel) parts.push(`Default embed model set to "${options.embedModel}".`);
      if (options.imageProvider) parts.push(`Default image provider set to "${options.imageProvider}".`);
      if (options.imageModel) parts.push(`Default image model set to "${options.imageModel}".`);
      if (options.ttsProvider)
        parts.push(`Default TTS provider set to "${options.ttsProvider}".`);
      if (options.ttsModel)
        parts.push(`Default TTS model set to "${options.ttsModel}".`);
      console.log(parts.join('\n'));
    } else {
      // Show current defaults
      const config = await configManager.loadConfig();

      if (options.json) {
        console.log(JSON.stringify({
          defaultProvider: config.defaultProvider ?? null,
          defaultEmbedProvider: config.defaultEmbedProvider ?? null,
          defaultEmbedModel: config.defaultEmbedModel ?? null,
          defaultImageProvider: config.defaultImageProvider ?? null,
          defaultImageModel: config.defaultImageModel ?? null,
          defaultTtsProvider: config.defaultTtsProvider ?? null,
          defaultTtsModel: config.defaultTtsModel ?? null,
        }));
      } else {
        if (config.defaultProvider) {
          console.log(`Default provider: ${config.defaultProvider}`);
        } else {
          console.log('No default provider configured.');
          console.log('Use "pai model default --name <provider>" to set one.');
        }
        if (config.defaultEmbedProvider || config.defaultEmbedModel) {
          const embedParts: string[] = [];
          if (config.defaultEmbedProvider) embedParts.push(`provider: ${config.defaultEmbedProvider}`);
          if (config.defaultEmbedModel) embedParts.push(`model: ${config.defaultEmbedModel}`);
          console.log(`Default embed: ${embedParts.join(', ')}`);
        }
        if (config.defaultImageProvider || config.defaultImageModel) {
          const imageParts: string[] = [];
          if (config.defaultImageProvider) imageParts.push(`provider: ${config.defaultImageProvider}`);
          if (config.defaultImageModel) imageParts.push(`model: ${config.defaultImageModel}`);
          console.log(`Default image: ${imageParts.join(', ')}`);
        }
        if (config.defaultTtsProvider || config.defaultTtsModel) {
          const ttsParts: string[] = [];
          if (config.defaultTtsProvider) ttsParts.push(`provider: ${config.defaultTtsProvider}`);
          if (config.defaultTtsModel) ttsParts.push(`model: ${config.defaultTtsModel}`);
          console.log(`Default TTS: ${ttsParts.join(', ')}`);
        }
      }
    }
  } catch (error) {
    if (error instanceof PAIError) {
      console.error(`Error: ${error.message}`);
      if (error.context) {
        console.error(`Context: ${JSON.stringify(error.context)}`);
      }
      process.exit(error.exitCode);
    } else {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }
  }
}

/**
 * Handle model resolve command — show the effective provider/model that would be used
 */
export async function handleModelResolve(options: ModelConfigOptions & { model?: string }): Promise<void> {
  const configManager = new ConfigurationManager(options);

  try {
    process.stderr.write(`Config: ${configManager.getConfigPath()}\n`);

    const config = await configManager.loadConfig();
    const provider = await configManager.getProvider(options.name);
    const resolved = resolveModel(provider, {
      ...(options.model !== undefined && { model: options.model }),
    });

    if (!resolved.model) {
      throw new PAIError(
        'No model could be resolved',
        1,
        { provider: provider.name, message: 'Configure a defaultModel or specify --model' }
      );
    }

    // Validate model if possible (warn only)
    const warning = validateModelId(resolved.model, provider);
    if (warning) {
      process.stderr.write(`Warning: ${warning}\n`);
    }

    const registryModels = getRegistryModels(provider.name);

    const output = {
      provider: resolved.provider,
      model: resolved.model,
      modelSource: resolved.modelSource,
      contextWindow: resolved.contextWindow ?? null,
      maxTokens: resolved.maxTokens ?? null,
      temperature: resolved.temperature ?? null,
      configured: {
        defaultProvider: config.defaultProvider ?? null,
        providerDefaultModel: provider.defaultModel ?? null,
        providerModels: provider.models ?? [],
        embed: {
          provider: config.defaultEmbedProvider ?? null,
          model: config.defaultEmbedModel ?? null,
        },
        image: {
          provider: config.defaultImageProvider ?? null,
          model: config.defaultImageModel ?? null,
        },
      },
      availableModels: {
        source: registryModels.length > 0 ? 'pi-ai' : 'none',
        models: registryModels,
      },
    };

    console.log(JSON.stringify(output, null, 2));
  } catch (error) {
    if (error instanceof PAIError) {
      console.error(`Error: ${error.message}`);
      if (error.context) {
        console.error(`Context: ${JSON.stringify(error.context)}`);
      }
      process.exit(error.exitCode);
    } else {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  }
}

/**
 * Handle model login command (OAuth providers)
 */
export async function handleModelLogin(options: ModelConfigOptions): Promise<void> {
  const configManager = new ConfigurationManager(options);

  try {
    if (!options.name) {
      throw new PAIError('Provider name is required', 1, {
        message: 'Use --name <provider-name>',
      });
    }

    // Check if this is an OAuth provider
    const oauthProviders = getOAuthProviders();
    const oauthProvider = getOAuthProvider(options.name);

    if (!oauthProvider) {
      const oauthIds = oauthProviders.map((p) => p.id).join(', ');
      throw new PAIError(
        `Provider "${options.name}" does not support OAuth login`,
        1,
        { message: `OAuth providers: ${oauthIds}` }
      );
    }

    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const prompt = (msg: string): Promise<string> =>
      new Promise((resolve) => rl.question(`${msg} `, resolve));

    try {
      console.log(`Logging in to ${oauthProvider.name}...`);

      const credentials = await oauthProvider.login({
        onAuth: (info) => {
          console.log(`\nOpen this URL in your browser:\n${info.url}`);
          if (info.instructions) console.log(info.instructions);
          console.log();
        },
        onPrompt: async (p) => {
          return await prompt(
            `${p.message}${p.placeholder ? ` (${p.placeholder})` : ''}:`
          );
        },
        onProgress: (msg) => console.log(msg),
      });

      // Load existing provider config or create new one
      let providerConfig;
      try {
        providerConfig = await configManager.getProvider(options.name);
      } catch {
        providerConfig = { name: options.name };
      }

      // Store OAuth credentials in the provider config
      providerConfig.oauth = {
        refresh: credentials.refresh,
        access: credentials.access,
        expires: credentials.expires,
        ...(Object.fromEntries(
          Object.entries(credentials).filter(
            ([k]) => !['refresh', 'access', 'expires'].includes(k)
          )
        )),
      };

      await configManager.addProvider(providerConfig);

      console.log(`\nProvider "${options.name}" logged in and credentials saved to config.`);
    } finally {
      rl.close();
    }
  } catch (error) {
    if (error instanceof PAIError) {
      console.error(`Error: ${error.message}`);
      if (error.context) {
        console.error(`Context: ${JSON.stringify(error.context)}`);
      }
      process.exit(error.exitCode);
    } else {
      console.error(
        `Error: ${error instanceof Error ? error.message : String(error)}`
      );
      process.exit(2);
    }
  }
}
