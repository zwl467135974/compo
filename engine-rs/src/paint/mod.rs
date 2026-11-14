//! The brush engine (PS semantics) — ported feature-by-feature from the
//! executable spec read in docs/photocraft-paint-study.md (photocraft
//! `crates/paint`, MIT/Apache-2.0, read as spec per AGENTS.md; attribution
//! in NOTICE.md).
//!
//! Decisions in force (docs/dev-plan-2026-11-14.md §6):
//! - **D1**: this is the ONE implementation — the editor consumes it via
//!   wasm/native shells; the TS `src/paint/stroke.ts` stays the frozen
//!   legacy engine for the existing round+hardness density semantics only.
//! - **D2**: two ink models, no silent migration — everything here is the
//!   coverage-with-cap family (`nv = c + v·(ceil−c)`); the legacy
//!   density-integration `../stroke.rs` semantics never change.
//!
//! Ticket order (study §8): rng → curve → tile → brush model → presets →
//! procedural tips → dynamics → render coverage → composite+live →
//! symmetry/outline → caches → retouch+mixer → .abr. Progress is tracked
//! in docs/paint-port-checklist.md.

pub mod brush;
pub mod curve;
pub mod mixer;
pub mod presets;
pub mod procedural;
pub mod rng;
pub mod tile;
