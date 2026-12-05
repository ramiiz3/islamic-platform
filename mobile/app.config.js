// Internal preview only. Replace the temporary identifiers before store submission.
const origin = process.env.EXPO_PUBLIC_PLATFORM_ORIGIN || '';
const local = !origin;
const androidBuildArchs = ['armeabi-v7a','arm64-v8a'];
if (process.env.EAS_BUILD==='true' && !origin) throw new Error('Configure EXPO_PUBLIC_PLATFORM_ORIGIN to the reachable HTTPS staging or production server before cloud builds.');
if (origin && (!/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?$/.test(origin) || new URL(origin).origin !== origin)) throw new Error('EXPO_PUBLIC_PLATFORM_ORIGIN must be an exact HTTPS origin.');
module.exports = {expo:{name:'IQRA',slug:'community-preview',version:'0.13.2',orientation:'default',icon:'./assets/iqra-app-icon.png',userInterfaceStyle:'automatic',splash:{image:'./assets/iqra-splash-symbol.png',resizeMode:'contain',backgroundColor:'#101c2c'},ios:{bundleIdentifier:'com.communitypreview.mobile',supportsTablet:true,infoPlist:{NSAppTransportSecurity:{NSAllowsLocalNetworking:local},NSCameraUsageDescription:'Choose to capture a photo or video for your community.',NSMicrophoneUsageDescription:'Choose to share a vocal recording or join a live session.',NSPhotoLibraryUsageDescription:'Choose photos and videos to share.'}},android:{package:'com.communitypreview.mobile',versionCode:3,adaptiveIcon:{foregroundImage:'./assets/iqra-adaptive-icon.png',backgroundColor:'#101c2c'}},plugins:[['expo-build-properties',{android:{
usesCleartextTraffic:local,
buildArchs:androidBuildArchs,
enableMinifyInReleaseBuilds:true,
enableBundleCompression:true,
gifEnabled:false,
webpEnabled:false,
webpAnimated:false,
enableShrinkResourcesInReleaseBuilds:true
}}]],extra:{internalPreview:true,eas:{projectId:"57b83cf4-7a27-4501-ad0a-364d034e2424"}}}};
