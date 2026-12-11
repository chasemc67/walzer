#![cfg(feature = "firewheel")]
mod common;
use audioadapter_buffers::direct::InterleavedSlice;
use firewheel::{
    backend::BackendProcessInfo, diff::Diff, node::StreamStatus, ActivateInfo, FirewheelContext,
};
use walzer::firewheel_node::{MusicConfig, MusicNode};
use std::{num::NonZeroU32, time::Duration};

#[test]
fn graph_renders_the_music_node_and_delivers_intensity_changes() {
    let mut context = FirewheelContext::new(Default::default());
    let mut processor = context
        .activate(ActivateInfo {
            sample_rate: NonZeroU32::new(48000).unwrap(),
            max_block_frames: NonZeroU32::new(128).unwrap(),
            num_stream_in_channels: 0,
            num_stream_out_channels: 2,
            input_to_output_latency_seconds: 0.0,
        })
        .unwrap();
    let quiet = MusicNode { intensity: 0.0 };
    let loud = MusicNode { intensity: 1.0 };
    let node = context
        .add_node(
            quiet,
            Some(MusicConfig {
                score: common::score().into(),
                ..Default::default()
            }),
        )
        .unwrap();
    context
        .connect(node, context.graph_out_node_id(), &[(0, 0), (1, 1)], false)
        .unwrap();
    context.update().unwrap();
    let mut before = 0.0f32;
    let mut after = 0.0f32;
    for block in 0..200 {
        if block == 40 {
            loud.diff(&quiet, Default::default(), &mut context.event_queue(node));
            context.update().unwrap();
        }
        let input = [];
        let mut output = [0.0; 256];
        processor.process(
            &InterleavedSlice::new(&input, 0, 128).unwrap(),
            &mut InterleavedSlice::new_mut(&mut output, 2, 128).unwrap(),
            BackendProcessInfo {
                frames: 128,
                process_timestamp: None,
                duration_since_stream_start: Duration::from_secs_f64(
                    block as f64 * 128.0 / 48000.0,
                ),
                input_stream_status: StreamStatus::empty(),
                output_stream_status: StreamStatus::empty(),
                dropped_frames: 0,
                process_to_playback_delay: None,
            },
        );
        let peak = output.iter().map(|v| v.abs()).fold(0.0, f32::max);
        if block < 40 {
            before = before.max(peak);
        } else {
            after = after.max(peak);
        }
    }
    assert_eq!(before, 0.0);
    assert!(after > 0.01, "Firewheel node produced no audible output");
}
