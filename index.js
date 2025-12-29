#!/usr/bin/env node

import { program } from 'commander';
import { spawn } from 'child_process';
import { createWriteStream } from 'fs';
import { basename, dirname, extname } from 'path';
import { existsSync, mkdirSync, statSync } from 'fs';
import chalk from 'chalk';

// Get current working directory environment
function getCurrentEnv() {
  const env = { ...process.env };
  // Ensure PWD is set to current working directory
  env.PWD = process.cwd();
  return env;
}

// Extract filename from Content-Disposition header
function extractFilenameFromHeader(contentDisposition) {
  const filenameMatch = contentDisposition.match(/filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/);
  if (filenameMatch && filenameMatch[1]) {
    let filename = filenameMatch[1].replace(/['"]/g, '');
    // Handle URL encoding
    try {
      filename = decodeURIComponent(filename);
    } catch {
      // If decoding fails, use as-is
    }
    return filename;
  }
  return null;
}

// Generate filename from URL with date and extension
function generateFilenameFromUrl(url) {
  try {
    const urlObj = new URL(url);
    const pathname = urlObj.pathname;
    
    // Try to get filename from pathname
    let filename = basename(pathname);
    
    // If no valid filename in pathname (empty or just '/'), use hostname
    if (!filename || filename === '/') {
      filename = urlObj.hostname.replace(/[^a-zA-Z0-9]/g, '_');
    }
    
    // Extract extension
    let ext = extname(filename);
    const nameWithoutExt = ext ? filename.slice(0, -ext.length) : filename;
    
    // Clean filename (remove invalid characters)
    const cleanName = nameWithoutExt.replace(/[^a-zA-Z0-9._-]/g, '_');
    
    // Generate date string (YYYY-MM-DD_HH-MM-SS)
    const now = new Date();
    const dateStr = now.toISOString()
      .replace(/T/, '_')
      .replace(/:/g, '-')
      .replace(/\..+/, '');
    
    // Combine: name_date.ext or name_date if no extension
    const finalFilename = ext 
      ? `${cleanName}_${dateStr}${ext}`
      : `${cleanName}_${dateStr}`;
    
    return finalFilename;
  } catch {
    // Fallback if URL parsing fails
    const dateStr = new Date().toISOString()
      .replace(/T/, '_')
      .replace(/:/g, '-')
      .replace(/\..+/, '');
    return `download_${dateStr}`;
  }
}

// Download a file from URL
async function downloadFile(url, outputPath) {
  return new Promise(async (resolve, reject) => {
    let fileStream;
    let reader;

    try {
      // Use a real browser User-Agent and proper headers
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept-Encoding': 'gzip, deflate, br',
        'Connection': 'keep-alive',
        'Upgrade-Insecure-Requests': '1',
      };

      const response = await fetch(url, {
        headers: headers,
        redirect: 'follow', // Explicitly follow redirects
        method: 'GET',
      });

      if (!response.ok) {
        reject(new Error(`HTTP error! status: ${response.status} ${response.statusText}`));
        return;
      }

      // Check Content-Disposition header for filename
      const contentDisposition = response.headers.get('content-disposition');
      let finalOutputPath = outputPath;
      
      if (contentDisposition) {
        const headerFilename = extractFilenameFromHeader(contentDisposition);
        if (headerFilename) {
          // If output path exists and is a directory, use header filename in that directory
          if (existsSync(outputPath)) {
            try {
              const stats = statSync(outputPath);
              if (stats.isDirectory()) {
                finalOutputPath = `${outputPath}/${headerFilename}`;
              }
            } catch {
              // If stat fails, assume it's a file path
            }
          } else {
            // If output path doesn't exist and has no extension, prefer header filename
            if (!extname(outputPath)) {
              finalOutputPath = headerFilename;
            }
          }
        }
      }

      const contentLength = response.headers.get('content-length');
      const totalBytes = contentLength ? parseInt(contentLength, 10) : 0;
      let downloadedBytes = 0;

      fileStream = createWriteStream(finalOutputPath);
      reader = response.body.getReader();

      // Handle file stream errors
      fileStream.on('error', (error) => {
        reader.cancel().catch(() => {});
        reject(error);
      });

      const pump = async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            if (!fileStream.write(value)) {
              // Wait for drain if buffer is full
              await new Promise((resolve) => fileStream.once('drain', resolve));
            }
            downloadedBytes += value.length;

            if (totalBytes > 0) {
              const percent = ((downloadedBytes / totalBytes) * 100).toFixed(2);
              process.stdout.write(`\rDownloaded: ${percent}% (${downloadedBytes}/${totalBytes} bytes)`);
            } else {
              process.stdout.write(`\rDownloaded: ${downloadedBytes} bytes`);
            }
          }
          fileStream.end();
          await new Promise((resolve) => fileStream.on('close', resolve));
          console.log('\nDownload completed!');
          resolve(finalOutputPath);
        } catch (error) {
          reader.cancel().catch(() => {});
          fileStream.destroy();
          reject(error);
        }
      };

      pump();
    } catch (error) {
      if (reader) reader.cancel().catch(() => {});
      if (fileStream) fileStream.destroy();
      reject(error);
    }
  });
}

// Run caffeinate with specified flags
function startCaffeinate(flags) {
  const caffeinateProcess = spawn('caffeinate', flags.split(' ').filter(f => f), {
    stdio: 'ignore',
    detached: false
  });

  return caffeinateProcess;
}

// Run a CLI command with the same environment as current directory
function runCommand(command, env) {
  return new Promise((resolve, reject) => {
    const shell = process.platform === 'win32' ? 'cmd' : '/bin/sh';
    const shellFlag = process.platform === 'win32' ? '/c' : '-c';

    const childProcess = spawn(shell, [shellFlag, command], {
      env: env,
      cwd: process.cwd(),
      stdio: 'inherit',
      shell: true
    });

    childProcess.on('error', (error) => {
      reject(error);
    });

    childProcess.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Command exited with code ${code}`));
      }
    });
  });
}

// Main download function
async function downloadWithCaffeinate(url, outputPath, caffeinateFlags) {
  const caffeinateProcess = startCaffeinate(caffeinateFlags);
  
  console.log(`Starting caffeinate with flags: ${caffeinateFlags}`);
  console.log(`Downloading: ${url}`);
  if (outputPath) {
    console.log(`Output: ${outputPath}`);
  }

  try {
    const finalPath = await downloadFile(url, outputPath);
    if (finalPath && finalPath !== outputPath) {
      console.log(`File saved as: ${finalPath}`);
    }
  } catch (error) {
    console.error(`\nDownload failed: ${error.message}`);
    caffeinateProcess.kill();
    process.exit(1);
  } finally {
    console.log('Stopping caffeinate...');
    caffeinateProcess.kill();
  }
}

// Main command execution function
async function runCommandWithCaffeinate(command, caffeinateFlags) {
  const caffeinateProcess = startCaffeinate(caffeinateFlags);
  const env = getCurrentEnv();
  
  console.log(`Starting caffeinate with flags: ${caffeinateFlags}`);
  console.log(`Running command: ${command}`);
  console.log(`Working directory: ${process.cwd()}`);

  try {
    await runCommand(command, env);
  } catch (error) {
    console.error(`\nCommand failed: ${error.message}`);
    caffeinateProcess.kill();
    process.exit(1);
  } finally {
    console.log('\nStopping caffeinate...');
    caffeinateProcess.kill();
  }
}

// Setup Commander
program
  .name('cafdl')
  .description('Download URLs or run commands while keeping Mac awake with caffeinate')
  .version('1.0.0');

program
  .command('download')
  .alias('d')
  .description('Download a URL while running caffeinate')
  .argument('<url>', 'URL to download')
  .option('-o, --output <path>', 'Output file path (default: filename from URL)')
  .option('-f, --flags <flags>', 'Caffeinate flags (default: -dimsu)', '-dimsu')
  .action(async (url, options) => {
    let outputPath = options.output;
    
    if (!outputPath) {
      // Generate filename from URL with date and extension
      outputPath = generateFilenameFromUrl(url);
    } else if (existsSync(outputPath)) {
      // Check if output path is a directory
      try {
        const stats = statSync(outputPath);
        if (stats.isDirectory()) {
          // If output path is an existing directory, generate filename and append
          const filename = generateFilenameFromUrl(url);
          outputPath = `${outputPath}/${filename}`;
        }
      } catch {
        // If stat fails, assume it's a file path
      }
    }

    // Create output directory if it doesn't exist
    const outputDir = dirname(outputPath);
    if (outputDir !== '.' && !existsSync(outputDir)) {
      mkdirSync(outputDir, { recursive: true });
    }

    await downloadWithCaffeinate(url, outputPath, options.flags);
  });

program
  .command('run')
  .alias('r')
  .description('Run a CLI command while running caffeinate')
  .argument('<command>', 'Command to run')
  .option('-f, --flags <flags>', 'Caffeinate flags (default: -dimsu)', '-dimsu')
  .action(async (command, options) => {
    await runCommandWithCaffeinate(command, options.flags);
  });

// Add explicit help command
program
  .command('help')
  .description('Display help for command')
  .argument('[command]', 'Command to show help for')
  .action((command) => {
    if (command) {
      const cmd = program.commands.find(c => c.name() === command || c.aliases().includes(command));
      if (cmd) {
        cmd.help();
      } else {
        console.error(`Unknown command: ${command}`);
        program.help();
      }
    } else {
      program.help();
    }
  });

// Configure help with colors
program.configureHelp({
  showGlobalOptions: true,
  helpWidth: process.stdout.columns || 80,
  // Style functions for colored help (available in Commander v13+)
  styleTitle: (str) => chalk.bold.cyan(str),
  styleUsage: (str) => chalk.green(str),
  styleDescription: (str) => chalk.yellow(str),
  styleOption: (str) => chalk.blue(str),
  styleArgument: (str) => chalk.magenta(str),
  styleSubcommand: (str) => chalk.green(str),
});

program.parse();

