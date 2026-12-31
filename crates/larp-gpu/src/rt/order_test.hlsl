// What a ray finds in the top level at `t0`: how the ray ended (0: it found nothing), then the
// instance it hit. For the tests of `fresh.rs`, compiled with
// `dxc -T cs_6_5 -E main -O3 -Qstrip_debug -Qstrip_reflect -Fo order_test.dxil order_test.hlsl`.
RaytracingAccelerationStructure scene : register(t0);
RWByteAddressBuffer found : register(u0);

[numthreads(1, 1, 1)]
void main() {
    RayDesc ray = { float3(0.25, 0.25, -1.0), 0.0, float3(0.0, 0.0, 1.0), 1000.0 };
    RayQuery<RAY_FLAG_FORCE_OPAQUE> query;
    query.TraceRayInline(scene, RAY_FLAG_NONE, 0xFF, ray);
    query.Proceed();
    bool hit = query.CommittedStatus() == COMMITTED_TRIANGLE_HIT;
    found.Store2(0, uint2(query.CommittedStatus(), hit ? query.CommittedInstanceID() : 0u));
}
