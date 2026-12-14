"""Exercise the production NVML paths without a physical GPU."""
from __future__ import annotations

import pytest

from agent.gpu_oc import GpuOcError, NvmlGpuOcBackend
from agent.inventory import annotate_nvidia_oc_capabilities
from agent.tests.test_gpu_oc_backend import FakeFunction, FakeNvmlWithUuid, bound_setting


@pytest.fixture
def library(monkeypatch):
    monkeypatch.setattr("agent.gpu_oc.time.sleep", lambda _: None)
    driver = FakeNvmlWithUuid()

    def supported(handle, count, output):
        bins = [810, 405, 810, 7001] if handle.value == 1000 else [810, 7001]
        if output is None:
            count._obj.value = len(bins)
            return 7
        assert len(output) == count._obj.value
        output[:] = bins
        return 0

    driver.nvmlDeviceGetSupportedMemoryClocks = FakeFunction(supported)
    driver.nvmlDeviceGetArchitecture = FakeFunction(lambda handle, value: assign(value, 7))
    driver.nvmlDeviceGetClockInfo = FakeFunction(
        lambda handle, domain, value: assign(value, 2392 if domain.value == 0 else 810)
    )
    return driver


def assign(output, value):
    output._obj.value = value
    return 0


def test_memory_clock_choices_follow_uuid_and_do_not_leak_across_index_reuse(library):
    rows = [
        {"index": i, "uuid": f"GPU-stable-{i}", "vendor": "nvidia"} for i in range(2)
    ]
    backend = NvmlGpuOcBackend(library)
    annotate_nvidia_oc_capabilities(rows, backend_factory=lambda: backend)
    assert rows[0]["supported_memory_clocks_mhz"] == [405, 810, 7001]
    assert rows[1]["supported_memory_clocks_mhz"] == [810, 7001]
    rows[0]["uuid"] = "GPU-replaced"
    annotate_nvidia_oc_capabilities(rows, backend_factory=lambda: backend)
    assert "supported_memory_clocks_mhz" not in rows[0]
    assert library.calls == []


@pytest.mark.parametrize("mhz", [801, 405])
def test_invalid_bin_on_last_card_prevents_all_mutations(library, mhz):
    backend = NvmlGpuOcBackend(library)
    previous = [bound_setting(0, power_limit_w=150)]
    current = [bound_setting(0, memory_clock_lock_mhz=405), bound_setting(1, memory_clock_lock_mhz=mhz)]
    with pytest.raises(GpuOcError, match=f"GPU 1 does not support memory clock lock {mhz}") as error:
        backend.transition(previous, current)
    assert error.value.failure_target["field"] == "memory_clock_lock_mhz"
    assert error.value.write_attempted is False
    with pytest.raises(GpuOcError, match="supported MHz: 810, 7001"):
        backend.validate_memory_locks(current)
    assert library.calls == []


def test_discovery_handles_one_resize_and_requires_identity_for_flight(library):
    attempts = []

    def resize(handle, count, output):
        attempts.append(count._obj.value)
        if output is None or len(output) < 2:
            count._obj.value += 1
            return 7
        output[:] = [405, 810]
        return 0

    library.nvmlDeviceGetSupportedMemoryClocks = FakeFunction(resize)
    backend = NvmlGpuOcBackend(library)
    backend.validate_memory_locks([bound_setting(0, memory_clock_lock_mhz=810)])
    assert attempts == [0, 1, 2]
    with pytest.raises(GpuOcError, match="expected GPU UUID"):
        backend.validate_memory_locks([{"index": 0, "memory_clock_lock_mhz": 810}])
    assert library.calls == []


@pytest.mark.parametrize("code", [15, 16])
def test_hardware_error_in_clock_table_cannot_be_treated_as_missing_capability(library, code):
    library.nvmlDeviceGetSupportedMemoryClocks = FakeFunction(lambda *_: code)
    with pytest.raises(GpuOcError) as fault:
        NvmlGpuOcBackend(library).transition([], [bound_setting(0, memory_clock_lock_mhz=810)])
    assert fault.value.hardware_fault and fault.value.nvml_codes == (code,)
    assert not fault.value.write_attempted and not library.calls


def test_missing_optional_table_does_not_guess_or_rescale_requested_mhz(library):
    library.nvmlDeviceGetSupportedMemoryClocks = FakeFunction(lambda *_: 3)
    backend = NvmlGpuOcBackend(library)
    backend.apply([bound_setting(0, memory_clock_lock_mhz=801)])
    assert library.calls == [("memory_lock", 801, 801)]
    assert backend.supported_memory_clocks() == {}


def test_corrupt_table_cannot_allocate_unbounded_memory(library):
    library.nvmlDeviceGetSupportedMemoryClocks = FakeFunction(
        lambda handle, count, data: assign(count, 2**32 - 1) or 7
    )
    with pytest.raises(GpuOcError, match="invalid count"):
        NvmlGpuOcBackend(library).validate_memory_locks([bound_setting(0, memory_clock_lock_mhz=810)])
    assert library.calls == []


def test_readback_waits_out_transient_and_keeps_draw_separate_from_limit(library):
    samples = iter([12000, 810, 810])
    library.nvmlDeviceGetClockInfo = FakeFunction(
        lambda handle, domain, value: assign(value, next(samples) if domain.value == 2 else 2392)
    )
    library.nvmlDeviceGetPowerManagementLimit = FakeFunction(lambda handle, value: assign(value, 150000))
    library.nvmlDeviceGetPowerUsage = FakeFunction(lambda handle, value: assign(value, 112500))
    library.nvmlDeviceGetGpcClkVfOffset = FakeFunction(lambda handle, value: assign(value, 275))
    target = bound_setting(0, core_clock_offset_mhz=275, core_clock_lock_mhz=2400,
                           power_limit_w=150, memory_clock_lock_mhz=810)
    row, = NvmlGpuOcBackend(library).verify_applied([target])
    assert row["samples"] == 3 and row["status"] == "matched"
    assert row["observed"] == {"power_limit_w": 150, "power_w": 112.5,
                               "core_clock_offset_mhz": 275, "graphics_clock_mhz": 2392,
                               "memory_clock_mhz": 810}


def test_mismatch_and_idle_clock_have_distinct_results(library):
    backend = NvmlGpuOcBackend(library)
    target = bound_setting(0, core_clock_lock_mhz=3000)
    idle, = backend.verify_applied([target])
    assert idle["status"] == "below_target"
    target["core_clock_lock_mhz"] = 2250
    mismatch, = backend.verify_applied([target], strict=False)
    assert mismatch["status"] == "mismatch"
    with pytest.raises(GpuOcError, match="readback mismatch"):
        backend.verify_applied([target])


def test_offset_readback_uses_p0_and_never_masks_hardware_fault(library):
    def offset(handle, info):
        assert info._obj.type == 0 and info._obj.pstate == 0
        info._obj.clockOffsetMHz = 260
        return 0

    backend = NvmlGpuOcBackend(library)
    library.nvmlDeviceGetClockOffsets = FakeFunction(offset)
    target = bound_setting(0, core_clock_offset_mhz=275)
    with pytest.raises(GpuOcError, match="requested 275, observed 260"):
        backend.verify_applied([target])
    library.nvmlDeviceGetClockOffsets = FakeFunction(lambda *_: 16)
    library.nvmlDeviceGetGpcClkVfOffset = FakeFunction(lambda *_: pytest.fail("unsafe fallback"))
    with pytest.raises(GpuOcError) as fault:
        backend.verify_applied([target], strict=False)
    assert fault.value.reset_required and fault.value.failure_target["index"] == 0
    assert library.calls == []
