use std::path::PathBuf;
use std::process::ExitCode;
use std::thread;
use std::time::Duration;

use anyhow::Result;
use clap::{Parser, Subcommand};

use mezon_capp_cli::commands::build::build_project;
use mezon_capp_cli::commands::dev::{start_dev_server_with_config, DevServerConfig};
use mezon_capp_cli::commands::doctor::{run_doctor, Severity};
use mezon_capp_cli::commands::init::{init_project_with_options, InitLanguage};
use mezon_capp_cli::commands::sign::{keygen_command, sign_command, verify_command};

#[derive(Debug, Parser)]
#[command(
    name = "capp",
    version,
    about = "Native CLI for building, validating, signing, and previewing Mezon Channel Apps (.wasm -> .mza)"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Scaffold a new Rust or freestanding C Wasm Channel App
    Init {
        /// Target directory
        #[arg(default_value = ".")]
        dir: PathBuf,
        /// Reverse-DNS app ID
        #[arg(long, default_value = "ai.mezon.sample-app")]
        id: String,
        /// Guest language template
        #[arg(long, value_enum, default_value_t = InitLanguage::Rust)]
        lang: InitLanguage,
        /// Always embed the SDK locally (.mezon/sdk or include/mezon_capp.h) for offline builds
        #[arg(long)]
        standalone: bool,
    },
    /// Compile the guest Wasm (or package a WebView HTML entry) into a .mza bundle
    Build {
        /// Project directory containing mezon.app.json
        #[arg(default_value = ".")]
        dir: PathBuf,
        /// Optional output .mza file path
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// Generate an Ed25519 key pair JSON compatible with Mezon signing
    Keygen {
        /// Optional path to write the generated key JSON (chmod 0600 on Unix)
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// Sign or countersign an .mza bundle with Ed25519 key files
    Sign {
        /// Input .mza bundle path
        input: PathBuf,
        /// Optional output path (defaults to overwriting input)
        #[arg(long)]
        out: Option<PathBuf>,
        /// Developer Ed25519 key JSON file
        #[arg(long)]
        dev_key: Option<PathBuf>,
        /// Registry Ed25519 key JSON file
        #[arg(long)]
        registry_key: Option<PathBuf>,
    },
    /// Verify .mza structure, digest, signatures, and SHA-256 of every file
    Verify {
        /// Input .mza bundle path
        input: PathBuf,
        /// Developer key JSON file or 64-char hex Ed25519 public key
        #[arg(long)]
        dev_key: Option<String>,
        /// Registry key JSON file or 64-char hex Ed25519 public key
        #[arg(long)]
        registry_key: Option<String>,
        /// Allow verifying unsigned bundles (digest + TOC SHA-256 only)
        #[arg(long)]
        allow_unsigned: bool,
    },
    /// Validate manifest, Wasm imports/exports, memory limits, and packaged .mza
    Doctor {
        /// Project directory containing mezon.app.json
        #[arg(default_value = ".")]
        dir: PathBuf,
    },
    /// Start the local Mezon Host Emulator (accepts a project directory or .mza bundle)
    #[command(visible_aliases = ["emu", "emulate"])]
    Dev {
        /// Project directory containing mezon.app.json, or a built .mza file
        #[arg(default_value = ".")]
        dir: PathBuf,
        /// Host emulator port (cross-origin sandbox runs on port + 1)
        #[arg(long, default_value_t = 4310)]
        port: u16,
        /// Mezon app token used server-side to sign fresh host-session web_app_data (or MEZON_APP_TOKEN env)
        #[arg(long)]
        app_token: Option<String>,
        /// Static pre-signed Mezon web_app_data served by /api/host-session (or MEZON_WEB_APP_DATA env)
        #[arg(long)]
        web_app_data: Option<String>,
        /// Default user ID/username when signing host-session web_app_data via --app-token (or MEZON_USER_ID env)
        #[arg(long)]
        user_id: Option<String>,
    },
}

fn run() -> Result<ExitCode> {
    let cli = Cli::parse();
    match cli.command {
        Commands::Init {
            dir,
            id,
            lang,
            standalone,
        } => {
            let abs = std::env::current_dir()?.join(&dir);
            init_project_with_options(&abs, &id, lang, standalone)?;
            let label = match lang {
                InitLanguage::Rust => "rust",
                InitLanguage::C => "c",
            };
            println!("Initialized {label} Wasm capp in {}", abs.display());
        }
        Commands::Build { dir, out } => {
            let res = build_project(&dir, out.as_deref())?;
            println!(
                "Built {} ({} bytes)",
                res.mza_path.display(),
                res.mza_bytes.len()
            );
        }
        Commands::Keygen { out } => {
            let kp = keygen_command(out.as_deref())?;
            println!("{}", serde_json::to_string_pretty(&kp)?);
        }
        Commands::Sign {
            input,
            out,
            dev_key,
            registry_key,
        } => {
            let dest = sign_command(
                &input,
                out.as_deref(),
                dev_key.as_deref(),
                registry_key.as_deref(),
            )?;
            println!("Signed {}", dest.display());
        }
        Commands::Verify {
            input,
            dev_key,
            registry_key,
            allow_unsigned,
        } => {
            let report = verify_command(
                &input,
                dev_key.as_deref(),
                registry_key.as_deref(),
                allow_unsigned,
            )?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        Commands::Doctor { dir } => {
            let report = run_doctor(&dir);
            for f in &report.findings {
                let sev = match f.severity {
                    Severity::Error => "ERROR",
                    Severity::Warn => "WARN",
                };
                match &f.file {
                    Some(file) => println!("[{sev}] {} ({file}): {}", f.code, f.message),
                    None => println!("[{sev}] {}: {}", f.code, f.message),
                }
            }
            if !report.ok {
                return Ok(ExitCode::FAILURE);
            }
            println!("Doctor passed with 0 errors.");
        }
        Commands::Dev {
            dir,
            port,
            app_token,
            web_app_data,
            user_id,
        } => {
            let app_token = app_token.or_else(|| std::env::var("MEZON_APP_TOKEN").ok());
            let web_app_data = web_app_data.or_else(|| std::env::var("MEZON_WEB_APP_DATA").ok());
            let user_id = user_id.or_else(|| std::env::var("MEZON_USER_ID").ok());
            let sandbox_port = port.checked_add(1).unwrap_or(0);
            let auth_label = if web_app_data
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty())
            {
                "static via --web-app-data"
            } else if app_token
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty())
            {
                "signed via --app-token"
            } else {
                "unsigned mock"
            };
            let handle = start_dev_server_with_config(
                &dir,
                port,
                sandbox_port,
                DevServerConfig {
                    app_token,
                    web_app_data,
                    default_user_id: user_id,
                },
            )?;
            println!("Mezon Host Emulator: {}", handle.host_url);
            println!("Manifest URL: {}/manifest.json", handle.host_url);
            println!("Bundle URL: {}/app.mza", handle.host_url);
            println!("Cross-origin sandbox iframe: {}", handle.sandbox_url);
            println!("Host session auth: {auth_label}");
            loop {
                thread::sleep(Duration::from_secs(3600));
            }
        }
    }
    Ok(ExitCode::SUCCESS)
}

fn main() -> ExitCode {
    match run() {
        Ok(code) => code,
        Err(err) => {
            eprintln!("Error: {err:#}");
            ExitCode::FAILURE
        }
    }
}
