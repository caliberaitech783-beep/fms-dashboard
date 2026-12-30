// Deploy into rg-liugong-telemetry. Uses the public IP that already exists there.
param location string = resourceGroup().location
param publicIpName string = 'pip-liugong-telemetry'
@minValue(1024)
@maxValue(65535)
param port int = 9000
@description('Addresses allowed to connect. Replace * with the LiuGong addresses once they are known.')
param allowedSources array = ['*']
param storageAccountName string = 'cmllfmscaliberargb3b0'
param storageResourceGroup string = 'cmll-fms-calibera-rg'
param tableName string = 'LiuGongRawMessages'
param vmSize string = 'Standard_B2ats_v2'
@secure()
@description('Leave the default. Nobody signs in with it: SSH is not reachable, and Azure Run command is used instead.')
param adminPassword string = 'A${newGuid()}'

var cloudInit = replace(replace(replace(replace(loadTextContent('cloud-init.yaml'),
  '__RECEIVER__', loadFileAsBase64('../receiver.js')),
  '__PORT__', string(port)),
  '__ACCOUNT__', storageAccountName),
  '__TABLE__', tableName)

resource publicIp 'Microsoft.Network/publicIPAddresses@2024-05-01' existing = {
  name: publicIpName
}
resource nsg 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: 'nsg-liugong-telemetry'
  location: location
  properties: {
    securityRules: [
      {
        name: 'liugong-data'
        properties: {
          priority: 100
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefix: length(allowedSources) == 1 ? allowedSources[0] : null
          sourceAddressPrefixes: length(allowedSources) == 1 ? null : allowedSources
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: string(port)
        }
      }
    ]
  }
}
resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: 'vnet-liugong-telemetry'
  location: location
  properties: {
    addressSpace: { addressPrefixes: ['10.60.0.0/24'] }
    subnets: [{ name: 'receiver', properties: { addressPrefix: '10.60.0.0/27', networkSecurityGroup: { id: nsg.id } } }]
  }
}
resource nic 'Microsoft.Network/networkInterfaces@2024-05-01' = {
  name: 'nic-liugong-telemetry'
  location: location
  properties: {
    ipConfigurations: [
      {
        name: 'primary'
        properties: {
          subnet: { id: vnet.properties.subnets[0].id }
          publicIPAddress: { id: publicIp.id }
        }
      }
    ]
  }
}
resource vm 'Microsoft.Compute/virtualMachines@2024-07-01' = {
  name: 'vm-liugong-telemetry'
  location: location
  identity: { type: 'SystemAssigned' }
  properties: {
    hardwareProfile: { vmSize: vmSize }
    storageProfile: {
      imageReference: { publisher: 'Canonical', offer: 'ubuntu-24_04-lts', sku: 'server', version: 'latest' }
      osDisk: { createOption: 'FromImage', diskSizeGB: 32, managedDisk: { storageAccountType: 'StandardSSD_LRS' } }
    }
    osProfile: {
      computerName: 'liugong'
      adminUsername: 'fmsadmin'
      adminPassword: adminPassword
      customData: base64(cloudInit)
    }
    networkProfile: { networkInterfaces: [{ id: nic.id }] }
    diagnosticsProfile: { bootDiagnostics: { enabled: true } }
  }
}
module storage 'storage.bicep' = {
  name: 'liugong-raw-table'
  scope: resourceGroup(storageResourceGroup)
  params: { storageAccountName: storageAccountName, tableName: tableName, principalId: vm.identity.principalId }
}

output address string = publicIp.properties.ipAddress
output port int = port
