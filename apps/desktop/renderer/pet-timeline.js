/**
 * 纯时间轴计算：不修改动作引擎状态或素材。
 * Pure timeline math: no engine-state or asset mutations.
 */
window.createPetTimeline = function createPetTimeline({ getFrameDuration, clamp }) {
  function getConfiguredFrameDurations(action, frameCount = action.asset?.frames) {
    const configured = action.playback?.frameDurationsMs;

    if (!Array.isArray(configured) || configured.length !== frameCount) {
      return null;
    }

    const durations = configured.map((value) => Number(value));
    return durations.every((value) => Number.isFinite(value) && value > 0)
      ? durations
      : null;
  }

  function getActionDuration(action) {
    const frameDurations = getConfiguredFrameDurations(action);

    if (frameDurations) {
      return frameDurations.reduce((total, duration) => total + duration, 0);
    }

    return action.durationMs || action.asset.frames * getFrameDuration(action);
  }

  function getActionHoldMinMs(action) {
    const holdMinMs = Number(action.holdMinMs);
    return Number.isFinite(holdMinMs) ? Math.max(0, holdMinMs) : 0;
  }

  function getHoldLoopFrameDuration(action) {
    const duration = Number(action.playback?.holdLoopFrameDurationMs);
    return Number.isFinite(duration) && duration > 0 ? duration : getFrameDuration(action);
  }

  function getHoldLoopFrameDurations(action, holdFrames) {
    const configuredDurations = action.playback?.holdLoopFrameDurationsMs;

    if (
      Array.isArray(configuredDurations) &&
      configuredDurations.length === holdFrames.length
    ) {
      const durations = configuredDurations.map((value) => Number(value));
      if (durations.every((value) => Number.isFinite(value) && value > 0)) {
        return durations;
      }
    }

    return Array(holdFrames.length).fill(getHoldLoopFrameDuration(action));
  }

  function getHoldLastFrameIndex(action, frameCount, elapsed) {
    if (!action.holdLastFrame || elapsed < getActionDuration(action)) {
      return null;
    }

    const configuredFrames = action.playback?.holdLoopFrameIndexes;
    const holdFrames = Array.isArray(configuredFrames)
      ? configuredFrames
          .map((frameIndex) => Number(frameIndex))
          .filter((frameIndex) => Number.isInteger(frameIndex) && frameIndex >= 0 && frameIndex < frameCount)
      : [];

    if (!holdFrames.length) {
      return frameCount - 1;
    }

    const holdElapsed = Math.max(0, elapsed - getActionDuration(action));
    const holdFrameDurations = getHoldLoopFrameDurations(action, holdFrames);
    const holdFrameIndex = getTimedLoopIndex(holdElapsed, holdFrameDurations);

    return holdFrames[holdFrameIndex];
  }

  function getRawFrameIndex(action, elapsed) {
    return Math.max(0, Math.floor(elapsed / getFrameDuration(action)));
  }

  function getFrameIndex(action, frameCount, elapsed) {
    const frameDurations = getConfiguredFrameDurations(action, frameCount);

    if (frameDurations) {
      if (!action.loop && !action.playback?.cycleDuringDuration) {
        const duration = frameDurations.reduce((total, value) => total + value, 0);
        return elapsed >= duration
          ? frameCount - 1
          : getTimedLoopIndex(elapsed, frameDurations);
      }

      return getTimedLoopIndex(elapsed, frameDurations);
    }

    const rawFrameIndex = getRawFrameIndex(action, elapsed);

    if (action.loop || action.playback?.cycleDuringDuration) {
      return rawFrameIndex % frameCount;
    }

    return Math.min(rawFrameIndex, frameCount - 1);
  }

  function getPressHoldPlayback(action) {
    return action.playback?.pressHold || null;
  }

  function getPickUpHoldFrameIndexes(action, frameCount) {
    const configuredFrames = getPressHoldPlayback(action)?.holdFrameIndexes;

    if (Array.isArray(configuredFrames) && configuredFrames.length) {
      const holdFrames = configuredFrames
        .map((frameIndex) => clamp(Number(frameIndex), 0, frameCount - 1))
        .filter((frameIndex) => Number.isFinite(frameIndex));

      if (holdFrames.length) {
        return holdFrames;
      }
    }

    return [Math.max(0, Math.min(frameCount - 1, Math.floor(frameCount / 2)))];
  }

  function getPickUpReleaseStartFrame(action, frameCount) {
    const configuredFrame = getPressHoldPlayback(action)?.releaseStartFrame;

    if (Number.isFinite(configuredFrame)) {
      return clamp(Number(configuredFrame), 0, frameCount - 1);
    }

    return Math.max(0, frameCount - 3);
  }

  function getPickUpPressStartFrame(action, frameCount) {
    const configuredFrame = getPressHoldPlayback(action)?.pressStartFrame;

    if (Number.isFinite(configuredFrame)) {
      return clamp(Number(configuredFrame), 0, frameCount - 1);
    }

    return 0;
  }

  function getPickUpHoldFrameDuration(action) {
    const duration = Number(getPressHoldPlayback(action)?.holdFrameDurationMs);
    return Number.isFinite(duration) && duration > 0 ? duration : getFrameDuration(action);
  }

  function getPickUpHoldFrameDurations(action, holdFrameCount) {
    const fallbackDuration = getPickUpHoldFrameDuration(action);
    const configuredDurations = getPressHoldPlayback(action)?.holdFrameDurationsMs;

    if (!Array.isArray(configuredDurations) || configuredDurations.length !== holdFrameCount) {
      return Array(holdFrameCount).fill(fallbackDuration);
    }

    return configuredDurations.map((configuredDuration) => {
      const duration = Number(configuredDuration);
      return Number.isFinite(duration) && duration > 0 ? duration : fallbackDuration;
    });
  }

  function getTimedLoopIndex(elapsedMs, frameDurationsMs) {
    if (!Array.isArray(frameDurationsMs) || !frameDurationsMs.length) {
      return 0;
    }

    const loopDurationMs = frameDurationsMs.reduce(
      (total, duration) => total + Math.max(0, Number(duration) || 0),
      0
    );

    if (loopDurationMs <= 0) {
      return 0;
    }

    let remainingMs = Math.max(0, Number(elapsedMs) || 0) % loopDurationMs;
    for (let index = 0; index < frameDurationsMs.length; index += 1) {
      const durationMs = Math.max(0, Number(frameDurationsMs[index]) || 0);
      if (remainingMs < durationMs) {
        return index;
      }
      remainingMs -= durationMs;
    }

    return frameDurationsMs.length - 1;
  }

  function getPickUpReleaseFrame(
    phase,
    rawFrameIndex,
    pressStartFrame,
    firstHoldFrame,
    releaseStartFrame,
    frameCount
  ) {
    if (phase === "holding") {
      return releaseStartFrame;
    }

    const finalFrame = Math.max(0, frameCount - 1);
    const liftingSpan = Math.max(1, firstHoldFrame - pressStartFrame);
    const liftingProgress = Math.max(
      0,
      Math.min(1, (rawFrameIndex - pressStartFrame) / liftingSpan)
    );
    const reverseLandingFrame = Math.floor(
      finalFrame - liftingProgress * (finalFrame - releaseStartFrame)
    );

    return Math.max(releaseStartFrame, Math.min(finalFrame, reverseLandingFrame));
  }

  return Object.freeze({
    getActionDuration,
    getActionHoldMinMs,
    getHoldLastFrameIndex,
    getRawFrameIndex,
    getFrameIndex,
    getPressHoldPlayback,
    getPickUpHoldFrameIndexes,
    getPickUpReleaseStartFrame,
    getPickUpPressStartFrame,
    getPickUpHoldFrameDurations,
    getTimedLoopIndex,
    getPickUpReleaseFrame
  });
};
