"""Exercise the real transition and readback paths with a stateful NVML fake."""
from __future__ import annotations

import pytest

from agent.gpu_oc import GpuOcError, NvmlGpuOcBackend
from agent.tests.test_gpu_oc_backend import FakeFunction, bound_setting
from agent.tests.test_gpu_oc_clear_integration import RecordingNvml


PROFILE = {
    "power_limit_w": 150,
    "core_clock_lock_mhz": 2400,
    "core_clock_offset_mhz": 240,
    "memory_clock_lock_mhz": 810,
}


class LiveNvml(RecordingNvml):
    def __init__(self):
        super().__init__()
        self.nvmlDeviceGetClockInfo = FakeFunction(self._clock)
        self.nvmlDeviceGetPowerManagementLimit = FakeFunction(self._power)
        self.nvmlDeviceGetGpcClkVfOffset = FakeFunction(self._offset)

    def _clock(self, handle, domain, output):
        gpu = self.hardware[handle.value - 1000]
        if domain.value == 0:
            lock = gpu["core_clock_lock_mhz"]
            output._obj.value = 2700 if lock is None else lock - 8
        else:
            output._obj.value = gpu["memory_clock_lock_mhz"] or 12000
        return 0

    def _power(self, handle, output):
        output._obj.value = int(self.hardware[handle.value - 1000]["power_limit_w"] * 1000)
        return 0

    def _offset(self, handle, output):
        output._obj.value = self.hardware[handle.value - 1000]["core_clock_offset_mhz"]
        return 0


@pytest.fixture
def driver(monkeypatch):
    monkeypatch.setattr("agent.gpu_oc._READBACK_INTERVAL_SECONDS", 0)
    library = LiveNvml()
    library.hardware[0].update(PROFILE)
    return library


def test_offset_only_update_keeps_verified_locks_and_preserves_complete_receipt(driver):
    old = bound_setting(0, **PROFILE)
    new = {**old, "core_clock_offset_mhz": 275}
    result = NvmlGpuOcBackend(driver).transition([old], [new])
    assert driver.writes == [(0, "core_clock_offset_mhz", 275)]
    assert result["reset"] == []
    assert result["write_attempted"] is True
    assert result["operations"][0]["index"] == 0
    assert set(result["operations"][0]["applied"]) == set(PROFILE)
    assert result["unchanged"] == [{
        "index": 0,
        "fields": ["power_limit_w", "core_clock_lock_mhz", "memory_clock_lock_mhz"],
    }]
    assert result["verification"][0]["status"] == "matched"


def test_live_equal_target_skips_writes_but_reapply_reestablishes_locks(driver):
    old = bound_setting(0, **PROFILE)
    backend = NvmlGpuOcBackend(driver)
    result = backend.transition([old], [old])
    assert driver.writes == []
    assert result["write_attempted"] is False
    assert set(result["unchanged"][0]["fields"]) == set(PROFILE)
    result = backend.transition([old], [{**old, "_force_reapply": True}])
    assert "unchanged" not in result
    assert driver.writes == [
        (0, "power_limit_w", 150),
        (0, "core_clock_lock_mhz", 2400),
        (0, "memory_clock_lock_mhz", 810),
        (0, "core_clock_offset_mhz", 240),
    ]


def test_same_saved_target_repairs_only_live_drift_and_respects_explicit_clear(driver):
    old = bound_setting(0, **PROFILE)
    driver.hardware[0]["memory_clock_lock_mhz"] = None
    backend = NvmlGpuOcBackend(driver)
    backend.transition([old], [old])
    assert driver.writes == [(0, "memory_clock_lock_mhz", 810)]
    driver.writes.clear()
    target = {key: value for key, value in old.items() if key != "memory_clock_lock_mhz"}
    result = backend.transition([old], [target])
    assert driver.writes == [(0, "memory_clock_lock_mhz", None)]
    assert result["reset"] == [{"index": 0, "reset": ["memory_clock_lock_mhz"]}]


def test_lower_verified_offset_before_relaxing_lock_and_raise_it_only_after_lock(driver):
    normal = bound_setting(0, **PROFILE)
    tighter = {**normal, "core_clock_offset_mhz": 275, "core_clock_lock_mhz": 2250}
    backend = NvmlGpuOcBackend(driver)
    backend.transition([normal], [tighter])
    backend.transition([tighter], [normal])
    assert driver.writes == [
        (0, "core_clock_lock_mhz", 2250), (0, "core_clock_offset_mhz", 275),
        (0, "core_clock_offset_mhz", 240), (0, "core_clock_lock_mhz", 2400),
    ]


def test_stale_previous_positive_offset_cannot_precede_reinstating_a_missing_lock(driver):
    old = bound_setting(0, **PROFILE)
    driver.hardware[0].update(core_clock_lock_mhz=None, core_clock_offset_mhz=0)
    NvmlGpuOcBackend(driver).transition([old], [{**old, "core_clock_offset_mhz": 200}])
    assert driver.writes == [(0, "core_clock_lock_mhz", 2400), (0, "core_clock_offset_mhz", 200)]


def test_lock_overshoot_blocks_positive_offset_and_restores_only_the_changed_lock(driver):
    old = bound_setting(0, **PROFILE)
    new = {**old, "core_clock_lock_mhz": 2250, "core_clock_offset_mhz": 275}

    def stuck_clock(handle, domain, output):
        if domain.value == 0:
            output._obj.value = 2392
            return 0
        return driver._clock(handle, domain, output)

    driver.nvmlDeviceGetClockInfo = FakeFunction(stuck_clock)
    with pytest.raises(GpuOcError, match="readback mismatch") as failure:
        NvmlGpuOcBackend(driver).transition([old], [new])
    assert driver.writes == [(0, "core_clock_lock_mhz", 2250), (0, "core_clock_lock_mhz", 2400)]
    assert failure.value.recovery["status"] == "rolled_back"
    assert failure.value.failure_target["field"] == "core_clock_lock_mhz"


def test_fault_during_offset_change_does_not_unlock_untouched_clocks(driver):
    old = bound_setting(0, **PROFILE)

    def reject_offset(handle, value):
        driver._set_core_offset(handle, value)
        return 16 if value.value == 290 else 0

    driver.nvmlDeviceSetGpcClkVfOffset = FakeFunction(reject_offset)
    with pytest.raises(GpuOcError) as failure:
        NvmlGpuOcBackend(driver).transition([old], [{**old, "core_clock_offset_mhz": 290}])
    assert driver.writes == [(0, "core_clock_offset_mhz", 290), (0, "core_clock_offset_mhz", 0)]
    assert failure.value.recovery["hardware_reset_required"] is True
    assert failure.value.recovery["confirmed_reset"] == [{
        "index": 0, "_expected_gpu_uuid": "GPU-stable-0", "reset": ["core_clock_offset_mhz"],
    }]


def test_prior_ownership_cannot_be_used_on_another_card_at_same_index(driver):
    previous = {**bound_setting(0, **PROFILE), "_expected_gpu_uuid": "GPU-replaced"}
    with pytest.raises(GpuOcError, match="ownership changed") as failure:
        NvmlGpuOcBackend(driver).transition([previous], [bound_setting(0, **PROFILE)])
    assert failure.value.write_attempted is False
    assert driver.writes == []


def test_failed_reapplication_of_a_lock_cannot_revive_a_high_offset(driver):
    old = bound_setting(0, core_clock_lock_mhz=2400, core_clock_offset_mhz=240)
    target = bound_setting(0, core_clock_lock_mhz=2400, _force_reapply=True)
    driver.nvmlDeviceSetGpuLockedClocks = FakeFunction(lambda *_args: 3)
    with pytest.raises(GpuOcError) as failure:
        NvmlGpuOcBackend(driver).transition([old], [target])
    assert driver.writes == [
        (0, "core_clock_offset_mhz", 0),
        (0, "core_clock_lock_mhz", None),
    ]
    assert failure.value.recovery["status"] == "partial"


def test_fault_during_final_check_compensates_offset_before_releasing_locks(driver):
    def fail_after_offset(handle, domain, output):
        gpu = driver.hardware[handle.value - 1000]
        if gpu["core_clock_offset_mhz"] == 200 and gpu["core_clock_lock_mhz"] == 2430:
            return 16
        return driver._clock(handle, domain, output)

    old = bound_setting(0, **PROFILE)
    target = {**old, "core_clock_offset_mhz": 200, "core_clock_lock_mhz": 2430}
    driver.nvmlDeviceGetClockInfo = FakeFunction(fail_after_offset)
    with pytest.raises(GpuOcError) as failure:
        NvmlGpuOcBackend(driver).transition([old], [target])
    assert failure.value.recovery["hardware_reset_required"] is True
    assert driver.writes == [
        (0, "core_clock_offset_mhz", 200), (0, "core_clock_lock_mhz", 2430),
        (0, "core_clock_offset_mhz", 0), (0, "core_clock_lock_mhz", None),
    ]


def test_later_card_fault_rolls_back_earlier_card_without_replaying_faulted_card(driver):
    for index in (1, 2):
        driver.hardware[index].update(PROFILE)
    previous = [bound_setting(index, **PROFILE) for index in range(3)]
    targets = [
        {**row, "core_clock_offset_mhz": offset}
        for row, offset in zip(previous, (275, 290, 260))
    ]

    def fail_second_card(handle, value):
        driver._set_core_offset(handle, value)
        return 16 if handle.value == 1001 and value.value == 290 else 0

    driver.nvmlDeviceSetGpcClkVfOffset = FakeFunction(fail_second_card)
    with pytest.raises(GpuOcError) as failure:
        NvmlGpuOcBackend(driver).transition(previous, targets)
    assert driver.writes == [
        (0, "core_clock_offset_mhz", 275), (1, "core_clock_offset_mhz", 290),
        (1, "core_clock_offset_mhz", 0), (0, "core_clock_offset_mhz", 240),
    ]
    assert failure.value.recovery["confirmed_reset"] == [{
        "index": 1, "_expected_gpu_uuid": "GPU-stable-1", "reset": ["core_clock_offset_mhz"],
    }]


def test_partial_fan_failure_is_not_hidden_by_rolling_back_another_field(driver):
    old = bound_setting(0, **PROFILE, fan_percent=65)
    target = {**old, "core_clock_offset_mhz": 275}
    speeds = [65, 65, 65]

    def apply_fan(_handle, fan, value):
        speeds[fan.value] = value.value
        return 3 if fan.value == 1 else 0

    def reset_fan(_handle, fan):
        speeds[fan.value] = None
        return 0

    driver.nvmlDeviceGetNumFans = FakeFunction(
        lambda _handle, count: setattr(count._obj, "value", len(speeds)) or 0
    )
    driver.nvmlDeviceSetFanSpeed_v2 = FakeFunction(apply_fan)
    driver.nvmlDeviceSetDefaultFanSpeed_v2 = FakeFunction(reset_fan)
    with pytest.raises(GpuOcError) as failure:
        NvmlGpuOcBackend(driver).transition([old], [target])
    assert driver.writes == [(0, "core_clock_offset_mhz", 275), (0, "core_clock_offset_mhz", 240)]
    assert speeds == [None, None, 65]
    assert failure.value.recovery["status"] == "failed"
    assert failure.value.recovery["confirmed_reset"] == []


@pytest.mark.parametrize(
    "second_policy,second_target,should_skip",
    [(1, 65, True), (0, 65, False), (1, 60, False)],
    ids=["all-manual-and-matching", "same-speed-but-auto", "one-target-drifted"],
)
def test_unchanged_fans_require_matching_manual_policy_and_target_on_every_fan(
    driver, second_policy, second_target, should_skip
):
    driver.hardware[0]["fan_percent"] = 65
    old = bound_setting(0, **PROFILE, fan_percent=65)
    new = {**old, "core_clock_offset_mhz": 275}

    def policy(_handle, fan, output):
        output._obj.value = [1, second_policy][fan.value]
        return 0

    def target(_handle, fan, output):
        output._obj.value = [65, second_target][fan.value]
        return 0

    driver.nvmlDeviceGetNumFans = FakeFunction(
        lambda _handle, count: setattr(count._obj, "value", 2) or 0
    )
    driver.nvmlDeviceGetFanControlPolicy_v2 = FakeFunction(policy)
    driver.nvmlDeviceGetTargetFanSpeed = FakeFunction(target)
    result = NvmlGpuOcBackend(driver).transition([old], [new])
    assert ("fan_percent" in result["unchanged"][0]["fields"]) is should_skip
    expected = [(0, "core_clock_offset_mhz", 275)]
    if not should_skip:
        expected.extend([(0, "fan_percent", 65), (0, "fan_percent", 65)])
    assert driver.writes == expected


@pytest.mark.parametrize("clear_offset", [False, True])
def test_do_not_release_lock_until_reduced_offset_is_observed(driver, clear_offset):
    old = bound_setting(0, **PROFILE)
    target = {**old, "core_clock_offset_mhz": 200}
    target.pop("core_clock_lock_mhz")
    if clear_offset:
        target.pop("core_clock_offset_mhz")
    driver.nvmlDeviceGetGpcClkVfOffset = FakeFunction(
        lambda _handle, output: setattr(output._obj, "value", 240) or 0
    )
    with pytest.raises(GpuOcError, match="readback mismatch") as failure:
        NvmlGpuOcBackend(driver).transition([old], [target])
    assert driver.writes == [
        (0, "core_clock_offset_mhz", 0 if clear_offset else 200),
        (0, "core_clock_offset_mhz", 240),
    ]
    assert failure.value.recovery["status"] == "rolled_back"
    assert failure.value.recovery["confirmed_reset"] == []


def test_rollback_does_not_restore_high_offset_if_previous_lock_did_not_settle(driver):
    old = bound_setting(0, **PROFILE)
    target = {**old, "core_clock_offset_mhz": 200, "fan_percent": 65}
    target.pop("core_clock_lock_mhz")

    def lock_still_released(handle, domain, output):
        if domain.value == 0:
            output._obj.value = 2700
            return 0
        return driver._clock(handle, domain, output)

    driver.nvmlDeviceSetFanSpeed_v2 = FakeFunction(lambda *_args: 3)
    driver.nvmlDeviceGetClockInfo = FakeFunction(lock_still_released)
    with pytest.raises(GpuOcError) as failure:
        NvmlGpuOcBackend(driver).transition([old], [target])
    assert (0, "core_clock_lock_mhz", 2400) in driver.writes
    assert (0, "core_clock_offset_mhz", 240) not in driver.writes
    assert failure.value.recovery["status"] == "partial"
    assert any("readback mismatch" in error for error in failure.value.recovery["errors"])
